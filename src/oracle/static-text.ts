import type { AstNode } from "./ast.ts";
import { memberName, propertyName, single, unwrap } from "./ast.ts";

export type StaticLookup = (identifier: AstNode) => AstNode | undefined;

const MAX_DEPTH = 32;

type Scalar = string | number;

function staticScalar(
  node: AstNode | null | undefined,
  lookup: StaticLookup,
  depth: number,
): Scalar | undefined {
  const inner = unwrap(node);
  if (inner === undefined || depth > MAX_DEPTH) {
    return undefined;
  }
  switch (inner.type) {
    case "Literal":
      return typeof inner.value === "string" || typeof inner.value === "number"
        ? inner.value
        : undefined;
    case "TemplateLiteral":
      return templateText(inner, lookup, depth);
    case "BinaryExpression":
      return inner.operator === "+" ? concatenation(inner, lookup, depth) : undefined;
    case "CallExpression":
      return joinedText(inner, lookup, depth);
    case "Identifier":
    case "MemberExpression": {
      const target = resolveReference(inner, lookup, depth);
      return target === undefined ? undefined : staticScalar(target, lookup, depth + 1);
    }
    default:
      return undefined;
  }
}

function templateText(node: AstNode, lookup: StaticLookup, depth: number): string | undefined {
  const quasis = node.quasis ?? [];
  const expressions = node.expressions ?? [];
  let text = "";
  for (const [index, quasi] of quasis.entries()) {
    const cooked = quasi.value?.cooked;
    if (typeof cooked !== "string") {
      return undefined;
    }
    text += cooked;
    const expression = expressions[index];
    if (expression !== undefined) {
      const value = staticScalar(expression, lookup, depth + 1);
      if (value === undefined) {
        return undefined;
      }
      text += String(value);
    }
  }
  return text;
}

function concatenation(node: AstNode, lookup: StaticLookup, depth: number): Scalar | undefined {
  const left = staticScalar(node.left, lookup, depth + 1);
  const right = staticScalar(node.right, lookup, depth + 1);
  if (left === undefined || right === undefined) {
    return undefined;
  }
  return typeof left === "number" && typeof right === "number" ? left + right : `${left}${right}`;
}

function joinedText(node: AstNode, lookup: StaticLookup, depth: number): string | undefined {
  const callee = unwrap(node.callee);
  const args = node.arguments ?? [];
  if (callee?.type !== "MemberExpression" || memberName(callee) !== "join" || args.length > 1) {
    return undefined;
  }
  const items = staticArray(callee.object, lookup, depth + 1);
  const separatorNode = args[0];
  const separator =
    separatorNode === undefined ? "," : staticScalar(separatorNode, lookup, depth + 1);
  if (items === undefined || separator === undefined) {
    return undefined;
  }
  const parts: Array<string> = [];
  for (const item of items) {
    const value = staticScalar(item, lookup, depth + 1);
    if (value === undefined) {
      return undefined;
    }
    parts.push(String(value));
  }
  return parts.join(String(separator));
}

function staticArray(
  node: AstNode | null | undefined,
  lookup: StaticLookup,
  depth: number,
): ReadonlyArray<AstNode> | undefined {
  const inner = unwrap(node);
  if (inner === undefined || depth > MAX_DEPTH) {
    return undefined;
  }
  if (inner.type === "Identifier" || inner.type === "MemberExpression") {
    const target = resolveReference(inner, lookup, depth);
    return target === undefined ? undefined : staticArray(target, lookup, depth + 1);
  }
  if (inner.type !== "ArrayExpression") {
    return undefined;
  }
  const items: Array<AstNode> = [];
  for (const element of inner.elements ?? []) {
    if (element === null) {
      return undefined;
    }
    if (element.type === "SpreadElement") {
      const spread = staticArray(element.argument, lookup, depth + 1);
      if (spread === undefined) {
        return undefined;
      }
      items.push(...spread);
    } else {
      items.push(element);
    }
  }
  return items;
}

function resolveReference(node: AstNode, lookup: StaticLookup, depth: number): AstNode | undefined {
  if (node.type === "Identifier") {
    return lookup(node);
  }
  const key = memberName(node);
  return key === undefined ? undefined : staticProperty(node.object, key, lookup, depth + 1);
}

function staticObject(
  node: AstNode | null | undefined,
  lookup: StaticLookup,
  depth = 0,
): AstNode | undefined {
  const inner = unwrap(node);
  if (inner === undefined || depth > MAX_DEPTH) {
    return undefined;
  }
  if (inner.type === "ObjectExpression") {
    return inner;
  }
  if (inner.type === "Identifier" || inner.type === "MemberExpression") {
    const target = resolveReference(inner, lookup, depth);
    return target === undefined ? undefined : staticObject(target, lookup, depth + 1);
  }
  return undefined;
}

type StaticProperty =
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" }
  | { readonly kind: "found"; readonly value: AstNode };

export function findStaticProperty(
  node: AstNode | null | undefined,
  key: string,
  lookup: StaticLookup,
  depth = 0,
): StaticProperty {
  const object = staticObject(node, lookup, depth);
  if (object === undefined) {
    return { kind: "unknown" };
  }
  const properties = object.properties ?? [];
  for (let index = properties.length - 1; index >= 0; index--) {
    const property = properties[index];
    if (property === null || property === undefined) {
      continue;
    }
    if (property.type === "SpreadElement") {
      const spread = findStaticProperty(property.argument, key, lookup, depth + 1);
      if (spread.kind !== "absent") {
        return spread;
      }
      continue;
    }
    if (property.type !== "Property") {
      return { kind: "unknown" };
    }
    if (property.computed === true && propertyName(property) === undefined) {
      return { kind: "unknown" };
    }
    if (propertyName(property) === key) {
      const value = single(property.value);
      return property.kind === "init" && property.method !== true && value !== undefined
        ? { kind: "found", value }
        : { kind: "unknown" };
    }
  }
  return { kind: "absent" };
}

function staticProperty(
  node: AstNode | null | undefined,
  key: string,
  lookup: StaticLookup,
  depth: number,
): AstNode | undefined {
  const found = findStaticProperty(node, key, lookup, depth);
  return found.kind === "found" ? found.value : undefined;
}

export function staticText(
  node: AstNode | null | undefined,
  lookup: StaticLookup,
): string | undefined {
  const value = staticScalar(node, lookup, 0);
  return value === undefined ? undefined : String(value);
}

export function staticStrings(
  node: AstNode | null | undefined,
  lookup: StaticLookup,
): ReadonlyArray<string> | undefined {
  const items = staticArray(node, lookup, 0);
  if (items === undefined) {
    return undefined;
  }
  const strings: Array<string> = [];
  for (const item of items) {
    const value = staticScalar(item, lookup, 1);
    if (typeof value !== "string") {
      return undefined;
    }
    strings.push(value);
  }
  return strings;
}

export function normalizeLawText(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.replaceAll(/\s+/g, " ").trim())
    .join("\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
}
