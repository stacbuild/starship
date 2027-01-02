import { Array, Function, Order, String } from "effect";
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
  return Array.flatMap(property.value.elements ?? [], (element) => {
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

export const ownsDeclared: {
  (text: string): (filename: string) => ReadonlyArray<string>;
  (filename: string, text: string): ReadonlyArray<string>;
} = Function.dual(2, (filename: string, text: string): ReadonlyArray<string> => {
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
});

export const ownedSources: {
  (oracleFiles: ReadonlyArray<string>): (packageDir: string) => ReadonlyArray<string>;
  (packageDir: string, oracleFiles: ReadonlyArray<string>): ReadonlyArray<string>;
} = Function.dual(
  2,
  (packageDir: string, oracleFiles: ReadonlyArray<string>): ReadonlyArray<string> => {
    const sources = new Set<string>();
    for (const file of oracleFiles) {
      for (const entry of ownsDeclared(file, readFileSync(join(packageDir, file), "utf8"))) {
        const source = String.split(entry, "#")[0] ?? "";
        if (source.length > 0) {
          sources.add(String.replace(/^\.\//, "")(source));
        }
      }
    }
    return Array.sort(
      Array.filter(
        [...sources],
        (source) =>
          statSync(join(packageDir, source), { throwIfNoEntry: false })?.isFile() === true,
      ),
      Order.make<string>((a, b) => String.localeCompare(b)(a)),
    );
  },
);
