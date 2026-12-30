import { Array, Function, String } from "effect";
import { basename, join, resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import { isValueWrapper, memberName, programStatements, single, unwrap, walk } from "./ast.ts";
import type { OwnedCode } from "./callee-graph.ts";
import { codeKey, wholeNames } from "./callee-graph.ts";
import { importedEffectHttpApi, importedEffectModule } from "./declarative-imports.ts";
import { declarativeBindings, isDeclarativeModule } from "./declarative.ts";
import { isOracleFile } from "./files.ts";
import { oracleMessage } from "./meta.ts";
import type { LoadProgram } from "./module-links.ts";
import { importedSite, patternNames, readText } from "./module-links.ts";
import { nearestPackage } from "./package-files.ts";
import { lawsInProgram, loaderOfPackage } from "./package-laws.ts";
import { ownedCode } from "./redundant-laws.ts";
import type { RuleDefinition } from "./rule.ts";

type OwnedNature = "logic" | "declarations" | "unknown";

type OwnedEntries = { readonly id: string; readonly owns: ReadonlyArray<string> };

type CodeSite = { readonly path: string; readonly name: string };

const FUNCTIONS: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const SCHEMA_CHECK = /^(?:is[A-Z]\w*|filter|refine|makeFilter|makeFilterGroup)$/;

type SchemaImports = {
  readonly schema: ReadonlySet<string>;
  readonly annotations: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
};

function isHttpAnnotation(
  object: AstNode | undefined,
  { annotations, namespaces }: SchemaImports,
): boolean {
  return (
    annotations.has(object?.name ?? "") ||
    (memberName(object) === "HttpApiSchema" && namespaces.has(unwrap(object?.object)?.name ?? ""))
  );
}

function isLogic(node: AstNode, imports: SchemaImports): boolean {
  switch (node.type) {
    case "Literal":
      return String.startsWith("/")(node.raw ?? "");
    case "NewExpression":
      return unwrap(node.callee)?.name === "RegExp";
    case "CallExpression":
      return unwrap(node.callee)?.name === "RegExp" || memberName(unwrap(node.callee)) === "check";
    case "MemberExpression":
      return (
        isHttpAnnotation(unwrap(node.object), imports) ||
        (imports.schema.has(unwrap(node.object)?.name ?? "") &&
          SCHEMA_CHECK.test(memberName(node) ?? ""))
      );
    default:
      return FUNCTIONS.has(node.type);
  }
}

function holdsLogic(node: AstNode, program: AstNode): boolean {
  const imports: SchemaImports = {
    ...importedEffectHttpApi(program),
    schema: importedEffectModule(program, "Schema"),
  };
  let held = false;
  walk(node, (child) => {
    const type = String.startsWith("TS")(child.type) && !isValueWrapper(child);
    held ||= !type && isLogic(child, imports);
    return !held && !type;
  });
  return held;
}

function declarationNamed(program: AstNode, name: string): AstNode | undefined {
  for (const statement of programStatements(program)) {
    const declared = single(statement.declaration) ?? statement;
    if (statement.type === "ExportDefaultDeclaration" && name === "default") {
      return declared;
    }
    if (declared.type === "VariableDeclaration") {
      for (const declarator of declared.declarations ?? []) {
        if (patternNames(declarator.id).includes(name)) {
          return declarator;
        }
      }
    } else if (
      (declared.type === "FunctionDeclaration" || declared.type === "ClassDeclaration") &&
      declared.id?.name === name
    ) {
      return declared;
    }
  }
  return undefined;
}

function isTypeName(program: AstNode, name: string): boolean {
  return Array.some(programStatements(program), (statement) => {
    const declared = single(statement.declaration) ?? statement;
    return (
      (declared.type === "TSTypeAliasDeclaration" || declared.type === "TSInterfaceDeclaration") &&
      declared.id?.name === name
    );
  });
}

function referencesOf(site: CodeSite, node: AstNode, load: LoadProgram): ReadonlyArray<CodeSite> {
  return Array.map(
    [...wholeNames(node)],
    (name) => importedSite(site.path, name, load) ?? { path: site.path, name },
  );
}

function namedNature(start: CodeSite, load: LoadProgram): OwnedNature {
  const program = load(start.path);
  if (program === undefined) {
    return "unknown";
  }
  if (declarationNamed(program, start.name) === undefined) {
    return isTypeName(program, start.name) ? "declarations" : "unknown";
  }
  const seen = new Set<string>();
  const queue = [start];
  for (let site = queue.shift(); site !== undefined; site = queue.shift()) {
    const key = `${site.path}#${site.name}`;
    const source = seen.has(key) ? undefined : load(site.path);
    const node = source === undefined ? undefined : declarationNamed(source, site.name);
    seen.add(key);
    if (source !== undefined && node !== undefined) {
      if (holdsLogic(node, source)) {
        return "logic";
      }
      queue.push(...referencesOf(site, node, load));
    }
  }
  return "declarations";
}

const ownedName = (code: OwnedCode): string | undefined =>
  code.name === undefined ? undefined : String.split(code.name, ".")[0];

function natureOf(code: OwnedCode | undefined, packageDir: string, load: LoadProgram): OwnedNature {
  if (code === undefined) {
    return "unknown";
  }
  const path = join(packageDir, code.file);
  const name = ownedName(code);
  if (name !== undefined) {
    return namedNature({ path, name }, load);
  }
  const program = load(path);
  if (program === undefined) {
    return "unknown";
  }
  return holdsLogic(program, program) ? "logic" : "declarations";
}

function needsNoOwner(code: OwnedCode | undefined, packageDir: string, load: LoadProgram): boolean {
  const path = code === undefined ? undefined : join(packageDir, code.file);
  const text = path === undefined ? undefined : readText(path);
  if (code === undefined || path === undefined || text === undefined) {
    return false;
  }
  const name = ownedName(code);
  if (name === undefined) {
    return isDeclarativeModule(path, text);
  }
  const program = load(path);
  return (
    declarativeBindings(path, text).has(name) ||
    (program !== undefined &&
      declarationNamed(program, name) === undefined &&
      isTypeName(program, name))
  );
}

export const logicTargets: {
  (packageDir: string): (owns: ReadonlyArray<string>) => ReadonlyArray<OwnedCode> | undefined;
  (owns: ReadonlyArray<string>, packageDir: string): ReadonlyArray<OwnedCode> | undefined;
} = Function.dual(
  2,
  (owns: ReadonlyArray<string>, packageDir: string): ReadonlyArray<OwnedCode> | undefined => {
    const load = loaderOfPackage(packageDir);
    const targets = new Map<string, OwnedCode>();
    for (const entry of owns) {
      const code = ownedCode(entry);
      if (code === undefined) {
        return undefined;
      }
      if (natureOf(code, packageDir, load) !== "declarations") {
        targets.set(codeKey(code), code);
      }
    }
    return [...targets.values()];
  },
);

const NO_LOGIC = "no function, regular expression, schema check, or HttpApiSchema annotation";

const wholeLawDetail = ({ id, owns }: OwnedEntries): string =>
  `Law "${id}" owns only declarations: ${Array.join(owns, ", ")} ${owns.length === 1 ? "holds" : "hold"} ${NO_LOGIC}, so the law can only repeat them. Event constants, a Schema.Struct without checks, and static Layer wiring need no law: delete "${id}". If strict ownership then reports the code as unowned, replace the custom wrapper factory with a standard declarative form (Schema.TaggedStruct, Schema.Struct, or a static Layer.mergeAll or Layer.provideMerge), which needs no owner. Never add a branch or a function to satisfy this rule.`;

const entryDetail = (id: string, entry: string): string =>
  `Law "${id}" lists ${entry} in owns, but it holds ${NO_LOGIC}: the law can kill no mutant there, and strict ownership asks no owner for it. Remove ${entry} from the owns list of "${id}". Never add a branch or a function to satisfy this rule.`;

function detailsOf(
  law: OwnedEntries,
  packageDir: string,
  load: LoadProgram,
): ReadonlyArray<string> {
  const declarations = Array.filter(
    law.owns,
    (entry) => natureOf(ownedCode(entry), packageDir, load) === "declarations",
  );
  if (declarations.length > 0 && declarations.length === law.owns.length) {
    return [wholeLawDetail(law)];
  }
  return Array.map(
    Array.filter(declarations, (entry) => needsNoOwner(ownedCode(entry), packageDir, load)),
    (entry) => entryDetail(law.id, entry),
  );
}

export const noDeclarationOnlyLaw: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag an oracleProperty whose owned code holds no function, no regular expression, no schema check or filter, and no HttpApiSchema annotation, because a law over pure declarations repeats the declaration. In a law that also owns logic, flag each owns entry that holds only declarations strict ownership exempts: types, abstract Context.Service ports, Schema declarations, constants, and static Layers.",
    },
    schema: [],
  },
  create(context) {
    const filename = resolve(context.filename);
    const owner = isOracleFile(basename(filename)) ? nearestPackage(filename) : undefined;
    if (owner === undefined) {
      return {};
    }
    return {
      Program(program) {
        const load = loaderOfPackage(owner.dir);
        for (const law of lawsInProgram(filename, program)) {
          for (const detail of detailsOf(law, owner.dir, load)) {
            context.report({
              node: law.node,
              message: oracleMessage(detail, "oracle/no-declaration-only-law"),
            });
          }
        }
      },
    };
  },
};
