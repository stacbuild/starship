import { Array, Function, Option, Result, String } from "effect";
import { parseSync } from "oxc-parser";
import type { AstNode } from "./ast.ts";
import {
  childNodes,
  isAstNode,
  keyName,
  memberName,
  programStatements,
  single,
  stringValue,
  unwrap,
} from "./ast.ts";
import type { StaticLookup } from "./static-text.ts";
import { findStaticProperty, staticStrings, staticText } from "./static-text.ts";

const ORACLE_MODULES: ReadonlySet<string> = new Set([
  "@stacbuild/starship/oracle",
  "@tanstack/oracles",
]);

export type LawFields = {
  readonly id: string;
  readonly statement: string;
  readonly limits: string | undefined;
  readonly feature: string | undefined;
};

type LawOwns = {
  readonly id: string;
  readonly owns: ReadonlyArray<string>;
  readonly statement: string | undefined;
  readonly feature: string | undefined;
  readonly driver: AstNode | undefined;
  readonly node: AstNode;
};

export const lineOf: {
  (node: AstNode): (text: string) => number;
  (text: string, node: AstNode): number;
} = Function.dual(2, (text: string, node: AstNode): number => {
  const offset = node.start ?? 0;
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (Option.getOrElse(String.charCodeAt(index)(text), () => Number.NaN) === 10) {
      line++;
    }
  }
  return line;
});

export function topLevelConsts(program: AstNode): ReadonlyMap<string, AstNode> {
  const consts = new Map<string, AstNode>();
  for (const raw of programStatements(program)) {
    const statement =
      raw.type === "ExportNamedDeclaration" ? (single(raw.declaration) ?? raw) : raw;
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") {
      continue;
    }
    for (const declarator of statement.declarations ?? []) {
      const init = single(declarator.init);
      const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
      if (name !== undefined && init !== undefined) {
        consts.set(name, init);
      }
    }
  }
  return consts;
}

export function constLookupOf(program: AstNode): StaticLookup {
  const consts = topLevelConsts(program);
  return (identifier) => consts.get(identifier.name ?? "");
}

type OracleBindings = {
  readonly calls: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
};

function oracleBindings(program: AstNode): OracleBindings {
  const calls = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of programStatements(program)) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type" ||
      !ORACLE_MODULES.has(stringValue(statement.source) ?? "")
    ) {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (local === undefined || specifier?.importKind === "type") {
        continue;
      }
      if (specifier?.type === "ImportNamespaceSpecifier") {
        namespaces.add(local);
      } else if (
        specifier?.type === "ImportSpecifier" &&
        keyName(specifier.imported) === "oracleProperty"
      ) {
        calls.add(local);
      }
    }
  }
  return { calls, namespaces };
}

function isOraclePropertyCall(node: AstNode, bindings: OracleBindings): boolean {
  if (node.type !== "CallExpression") {
    return false;
  }
  const callee = unwrap(node.callee);
  if (callee?.type === "Identifier") {
    return bindings.calls.has(callee.name ?? "");
  }
  const object = unwrap(callee?.object);
  return (
    callee?.type === "MemberExpression" &&
    memberName(callee) === "oracleProperty" &&
    object?.type === "Identifier" &&
    bindings.namespaces.has(object.name ?? "")
  );
}

export function oraclePropertyCalls(program: AstNode): ReadonlyArray<AstNode> {
  const bindings = oracleBindings(program);
  const found: Array<AstNode> = [];
  const visit = (node: AstNode): void => {
    if (isOraclePropertyCall(node, bindings)) {
      found.push(node);
    }
    for (const child of childNodes(node)) {
      visit(child);
    }
  };
  visit(program);
  return found;
}

export const lawIdOf: {
  (lookup: StaticLookup): (options: AstNode | null | undefined) => string | undefined;
  (options: AstNode | null | undefined, lookup: StaticLookup): string | undefined;
} = Function.dual(
  2,
  (options: AstNode | null | undefined, lookup: StaticLookup): string | undefined => {
    const idProperty = findStaticProperty(options, "id", lookup);
    return idProperty.kind === "found" ? staticText(idProperty.value, lookup) : undefined;
  },
);

export const lawOwnsOf: {
  (lookup: StaticLookup): (call: AstNode) => ReadonlyArray<string>;
  (call: AstNode, lookup: StaticLookup): ReadonlyArray<string>;
} = Function.dual(2, (call: AstNode, lookup: StaticLookup): ReadonlyArray<string> => {
  const owns = findStaticProperty(call.arguments?.[0], "owns", lookup);
  return owns.kind === "found" ? (staticStrings(owns.value, lookup) ?? []) : [];
});

type StaticFeature =
  | { readonly kind: "absent" }
  | { readonly kind: "unknown"; readonly node: AstNode }
  | { readonly kind: "found"; readonly node: AstNode; readonly text: string };

export const lawFeatureOf: {
  (lookup: StaticLookup): (call: AstNode) => StaticFeature;
  (call: AstNode, lookup: StaticLookup): StaticFeature;
} = Function.dual(2, (call: AstNode, lookup: StaticLookup): StaticFeature => {
  const law = findStaticProperty(call.arguments?.[0], "law", lookup);
  if (law.kind !== "found") {
    return law.kind === "absent" ? law : { kind: "unknown", node: call };
  }
  const feature = findStaticProperty(law.value, "feature", lookup);
  if (feature.kind !== "found") {
    return feature.kind === "absent" ? feature : { kind: "unknown", node: law.value };
  }
  const text = staticText(feature.value, lookup);
  return text === undefined
    ? { kind: "unknown", node: feature.value }
    : { kind: "found", node: feature.value, text };
});

const featureText = (feature: StaticFeature): string | undefined =>
  feature.kind === "found" ? feature.text : undefined;

type StaticLawStatement =
  | { readonly kind: "ok"; readonly node: AstNode; readonly text: string }
  | { readonly kind: "error"; readonly node: AstNode; readonly message: string };

const STATIC_LAW_FIX =
  "Write `law` inline in this oracle file or as a top-level `const` here, not imported or computed at runtime.";

const STATIC_TEXT_FIX =
  "Write it in this oracle file as a string, a template, a + concatenation, an array .join(), or a top-level `const` of those.";

function lawStatementOf(
  call: AstNode,
  lookup: StaticLookup,
): { readonly node: AstNode; readonly text: string } | undefined {
  const law = findStaticProperty(call.arguments?.[0], "law", lookup);
  const found =
    law.kind === "found" ? findStaticProperty(law.value, "statement", lookup) : undefined;
  const text = found?.kind === "found" ? staticText(found.value, lookup) : undefined;
  return found?.kind === "found" && text !== undefined ? { node: found.value, text } : undefined;
}

export const resolveLawStatement: {
  (lookup: StaticLookup): (call: AstNode) => StaticLawStatement;
  (call: AstNode, lookup: StaticLookup): StaticLawStatement;
} = Function.dual(2, (call: AstNode, lookup: StaticLookup): StaticLawStatement => {
  const options = call.arguments?.[0];
  const id = lawIdOf(options, lookup);
  const subject = id === undefined ? "oracleProperty" : `oracleProperty "${id}"`;
  const law = findStaticProperty(options, "law", lookup);
  if (law.kind !== "found") {
    return {
      kind: "error",
      node: options ?? call,
      message: `${subject} has no statically resolvable \`law\`. ${STATIC_LAW_FIX}`,
    };
  }
  const statementProperty = findStaticProperty(law.value, "statement", lookup);
  if (statementProperty.kind === "unknown") {
    return {
      kind: "error",
      node: law.value,
      message: `${subject} has no statically resolvable \`law\`. ${STATIC_LAW_FIX}`,
    };
  }
  if (statementProperty.kind !== "found") {
    return {
      kind: "error",
      node: law.value,
      message: `${subject} has no statically resolvable \`law.statement\`. ${STATIC_TEXT_FIX}`,
    };
  }
  const statement = staticText(statementProperty.value, lookup);
  if (statement === undefined) {
    return {
      kind: "error",
      node: statementProperty.value,
      message: `${subject} has no statically resolvable \`law.statement\`. ${STATIC_TEXT_FIX}`,
    };
  }
  const limitsProperty = findStaticProperty(law.value, "limits", lookup);
  if (limitsProperty.kind !== "absent") {
    const limits =
      limitsProperty.kind === "found" ? staticText(limitsProperty.value, lookup) : undefined;
    if (limits === undefined) {
      return {
        kind: "error",
        node: limitsProperty.kind === "found" ? limitsProperty.value : law.value,
        message: `${subject} has a \`law.limits\` that is not statically resolvable. ${STATIC_TEXT_FIX}`,
      };
    }
  }
  return { kind: "ok", node: statementProperty.value, text: statement };
});

export const lawFields: {
  (lookup: StaticLookup): (call: AstNode) => Result.Result<LawFields, string>;
  (call: AstNode, lookup: StaticLookup): Result.Result<LawFields, string>;
} = Function.dual(2, (call: AstNode, lookup: StaticLookup): Result.Result<LawFields, string> => {
  const options = call.arguments?.[0];
  const id = lawIdOf(options, lookup);
  if (id === undefined) {
    return Result.fail("oracleProperty has no statically resolvable `id`");
  }
  const law = findStaticProperty(options, "law", lookup);
  if (law.kind !== "found") {
    return Result.fail(`oracleProperty "${id}" has no statically resolvable \`law\``);
  }
  const statementProperty = findStaticProperty(law.value, "statement", lookup);
  const statement =
    statementProperty.kind === "found" ? staticText(statementProperty.value, lookup) : undefined;
  if (statement === undefined) {
    return Result.fail(`oracleProperty "${id}" has no statically resolvable \`law.statement\``);
  }
  const featureProperty = findStaticProperty(law.value, "feature", lookup);
  const feature =
    featureProperty.kind === "found" ? staticText(featureProperty.value, lookup) : undefined;
  if (featureProperty.kind === "found" && feature === undefined) {
    return Result.fail(
      `oracleProperty "${id}" has a \`law.feature\` that is not statically resolvable`,
    );
  }
  const limitsProperty = findStaticProperty(law.value, "limits", lookup);
  if (limitsProperty.kind === "absent") {
    return Result.succeed({ id, statement, limits: undefined, feature });
  }
  const limits =
    limitsProperty.kind === "found" ? staticText(limitsProperty.value, lookup) : undefined;
  return limits === undefined
    ? Result.fail(`oracleProperty "${id}" has a \`law.limits\` that is not statically resolvable`)
    : Result.succeed({ id, statement, limits, feature });
});

export function lawOwnsInProgram(program: AstNode): ReadonlyArray<LawOwns> {
  const lookup = constLookupOf(program);
  return Array.flatMap(oraclePropertyCalls(program), (node) => {
    const id = lawIdOf(node.arguments?.[0], lookup);
    const driver = findStaticProperty(node.arguments?.[0], "driver", lookup);
    return id === undefined
      ? []
      : [
          {
            id,
            owns: lawOwnsOf(node, lookup),
            statement: lawStatementOf(node, lookup)?.text,
            feature: featureText(lawFeatureOf(node, lookup)),
            driver: driver.kind === "found" ? driver.value : undefined,
            node,
          },
        ];
  });
}

export const parseProgram: {
  (text: string): (file: string) => AstNode | undefined;
  (file: string, text: string): AstNode | undefined;
} = Function.dual(2, (file: string, text: string): AstNode | undefined => {
  try {
    const parsed = parseSync(file, text);
    const program: unknown = parsed.program;
    return parsed.errors.length === 0 && isAstNode(program) ? program : undefined;
  } catch {
    return undefined;
  }
});
