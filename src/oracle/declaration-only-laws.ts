import { Array, String } from "effect";
import { basename, join, resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import { isValueWrapper, memberName, programStatements, single, unwrap, walk } from "./ast.ts";
import type { OwnedCode } from "./callee-graph.ts";
import { wholeNames } from "./callee-graph.ts";
import { importedEffectHttpApi, importedEffectModule } from "./declarative-imports.ts";
import { isOracleFile } from "./files.ts";
import { oracleMessage } from "./meta.ts";
import type { LoadProgram } from "./module-links.ts";
import { importedSite, patternNames } from "./module-links.ts";
import { nearestPackage } from "./package-files.ts";
import { lawsInProgram, loaderOfPackage } from "./package-laws.ts";
import { ownedCode } from "./redundant-laws.ts";
import type { RuleDefinition } from "./rule.ts";

type OwnedNature = "logic" | "declarations" | "unknown";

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

function referencesOf(site: CodeSite, node: AstNode, load: LoadProgram): ReadonlyArray<CodeSite> {
  return Array.map(
    [...wholeNames(node)],
    (name) => importedSite(site.path, name, load) ?? { path: site.path, name },
  );
}

function namedNature(start: CodeSite, load: LoadProgram): OwnedNature {
  const program = load(start.path);
  if (program === undefined || declarationNamed(program, start.name) === undefined) {
    return "unknown";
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

function natureOf(code: OwnedCode | undefined, packageDir: string, load: LoadProgram): OwnedNature {
  if (code === undefined) {
    return "unknown";
  }
  const path = join(packageDir, code.file);
  if (code.name !== undefined) {
    return namedNature({ path, name: String.split(code.name, ".")[0] ?? "" }, load);
  }
  const program = load(path);
  if (program === undefined) {
    return "unknown";
  }
  return holdsLogic(program, program) ? "logic" : "declarations";
}

export const noDeclarationOnlyLaw: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag an oracleProperty whose owned code holds no function, no regular expression, no schema check or filter, and no HttpApiSchema annotation: a law over pure declarations repeats the declaration.",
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
          if (
            law.owns.length > 0 &&
            Array.every(
              law.owns,
              (entry) => natureOf(ownedCode(entry), owner.dir, load) === "declarations",
            )
          ) {
            context.report({
              node: law.node,
              message: oracleMessage(
                `Law "${law.id}" owns only declarations: ${Array.join(law.owns, ", ")} ${law.owns.length === 1 ? "holds" : "hold"} no function, regular expression, schema check, or HttpApiSchema annotation, so the law can only repeat them. Event constants, a Schema.Struct without checks, and static Layer wiring need no law: delete "${law.id}". If strict ownership then reports the code as unowned, replace the custom wrapper factory with a standard declarative form (Schema.TaggedStruct, Schema.Struct, or a static Layer.mergeAll or Layer.provideMerge), which needs no owner. Never add a branch or a function to satisfy this rule.`,
                "oracle/no-declaration-only-law",
              ),
            });
          }
        }
      },
    };
  },
};
