import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import type { AstNode } from "./ast.ts";
import { childNodes, isAstNode, keyName, stringValue, unwrap } from "./ast.ts";

const ASSERTION_NAMES = ["assert", "assertType", "chai", "expect", "expectTypeOf"];

const ASSERTION_MODULES = new Set(["assert", "node:assert", "node:assert/strict"]);

function assertionNames(program: AstNode): ReadonlySet<string> {
  const names = new Set(ASSERTION_NAMES);
  for (const statement of childNodes(program)) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }
    const node = ASSERTION_MODULES.has(stringValue(statement.source) ?? "");
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (specifier === null || local === undefined) {
        continue;
      }
      const imported =
        specifier.type === "ImportSpecifier" ? keyName(specifier.imported) : undefined;
      if (node || (imported !== undefined && ASSERTION_NAMES.includes(imported))) {
        names.add(local);
      }
    }
  }
  return names;
}

function isAssertionCall(call: AstNode, names: ReadonlySet<string>): boolean {
  let callee = unwrap(call.callee);
  while (callee?.type === "MemberExpression" || callee?.type === "CallExpression") {
    callee = unwrap(callee.type === "MemberExpression" ? callee.object : callee.callee);
  }
  return callee?.type === "Identifier" && names.has(callee.name ?? "");
}

function ownsEntries(property: AstNode): ReadonlyArray<string> {
  if (
    property.type !== "Property" ||
    property.computed === true ||
    property.key?.type !== "Identifier" ||
    property.key.name !== "owns" ||
    property.shorthand === true ||
    property.method === true ||
    !isAstNode(property.value) ||
    property.value.type !== "ArrayExpression"
  ) {
    return [];
  }
  return (property.value.elements ?? []).flatMap((element) => {
    if (element?.type === "Literal" && typeof element.value === "string") {
      return [element.value];
    }
    const cooked = element?.quasis?.[0]?.value?.cooked;
    return element?.type === "TemplateLiteral" &&
      (element.expressions?.length ?? 0) === 0 &&
      typeof cooked === "string"
      ? [cooked]
      : [];
  });
}

export function ownsDeclared(filename: string, text: string): ReadonlyArray<string> {
  const parsed = parseSync(filename, text);
  const program: unknown = parsed.program;
  if (!isAstNode(program)) {
    return [];
  }
  const names = assertionNames(program);
  const entries: Array<string> = [];
  const visit = (node: AstNode, compared: boolean): void => {
    let inside = compared;
    if (node.type === "CallExpression") {
      inside ||= isAssertionCall(node, names);
      if (!inside) {
        for (const argument of node.arguments ?? []) {
          for (const property of argument?.type === "ObjectExpression"
            ? (argument.properties ?? [])
            : []) {
            if (property !== null) {
              entries.push(...ownsEntries(property));
            }
          }
        }
      }
    }
    for (const child of childNodes(node)) {
      visit(child, inside);
    }
  };
  visit(program, false);
  return entries;
}

export function ownedSources(
  packageDir: string,
  oracleFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const sources = new Set<string>();
  for (const file of oracleFiles) {
    for (const entry of ownsDeclared(file, readFileSync(join(packageDir, file), "utf8"))) {
      const source = entry.split("#")[0] ?? "";
      if (source.length > 0) {
        sources.add(source.replace(/^\.\//, ""));
      }
    }
  }
  return [...sources]
    .filter((source) => statSync(join(packageDir, source), { throwIfNoEntry: false })?.isFile())
    .toSorted((a, b) => a.localeCompare(b));
}
