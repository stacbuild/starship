import { Array, Function, Option, Order, Result, Schema, String } from "effect";
import type { AstNode } from "./ast.ts";
import {
  isAstNode,
  isRecord,
  isValueWrapper,
  nodeEntries,
  programStatements,
  propertyName,
  single,
  unwrap,
} from "./ast.ts";
import { sha256 } from "./digests.ts";
import { isTestkitFile } from "./files.ts";
import { constLookupOf, oraclePropertyCalls } from "./law-calls.ts";
import type { LoadProgram } from "./module-links.ts";
import { importedSite, importLinks, patternNames } from "./module-links.ts";
import { findStaticProperty } from "./static-text.ts";

const BODY_VERSION = "v1";

const HASH_LENGTH = 16;

const CODE_KEYS: ReadonlyArray<string> = [
  "name",
  "operator",
  "prefix",
  "kind",
  "async",
  "generator",
  "computed",
  "static",
  "method",
  "await",
  "optional",
  "key",
  "id",
  "param",
  "params",
  "parameter",
  "init",
  "tag",
  "quasi",
  "quasis",
  "object",
  "property",
  "callee",
  "arguments",
  "superClass",
  "meta",
  "source",
  "options",
  "left",
  "right",
  "test",
  "update",
  "discriminant",
  "consequent",
  "alternate",
  "cases",
  "block",
  "handler",
  "finalizer",
  "label",
  "argument",
  "expression",
  "expressions",
  "elements",
  "properties",
  "members",
  "initializer",
  "value",
  "declaration",
  "declarations",
  "decorators",
  "body",
  "openingElement",
  "attributes",
  "namespace",
  "children",
];

const RUNTIME_TS_NODES: ReadonlySet<string> = new Set([
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSParameterProperty",
]);

const OPTIONAL_CODE: ReadonlySet<string> = new Set(["CallExpression", "MemberExpression"]);

const KEYED: ReadonlySet<string> = new Set([
  "Property",
  "MethodDefinition",
  "PropertyDefinition",
  "AccessorProperty",
]);

const UNLOCKED_OPTIONS: ReadonlyArray<string> = ["id", "owns", "law"];

type Code = string | number | boolean | null | ReadonlyArray<Code>;

type Unit = { readonly path: string; readonly name: string };

type Written = { readonly text: string; readonly names: ReadonlySet<string> };

type Marks = {
  readonly skipped: ReadonlySet<AstNode>;
  readonly laws: ReadonlySet<AstNode>;
};

type FileCode = {
  readonly declared: ReadonlyMap<string, AstNode>;
  readonly imported: ReadonlySet<string>;
  readonly loose: ReadonlyArray<AstNode>;
  readonly marks: Marks;
  readonly written: Map<AstNode, Written>;
};

function isErased(node: AstNode): boolean {
  return (
    node.type === "EmptyStatement" ||
    (String.startsWith("TS")(node.type) && !RUNTIME_TS_NODES.has(node.type))
  );
}

function literalCode(node: AstNode): Code {
  const fields = new Map<string, unknown>(nodeEntries(node));
  const regex = fields.get("regex");
  if (regex !== undefined && regex !== null) {
    return ["RegExp", node.raw ?? ""];
  }
  return typeof fields.get("bigint") === "string"
    ? ["BigInt", globalThis.String(fields.get("bigint"))]
    : ["Literal", typeof node.value, globalThis.String(node.value)];
}

function textCode(node: AstNode): Code | undefined {
  const { value } = node;
  if (node.type === "JSXText") {
    return ["JSXText", String.trim(String.replaceAll(/\s+/g, " ")(globalThis.String(value)))];
  }
  if (node.type === "TemplateElement") {
    const rawValue: unknown = value;
    const cooked = isRecord(rawValue) ? rawValue["cooked"] : undefined;
    return ["TemplateElement", typeof cooked === "string" ? cooked : null];
  }
  return node.type === "Literal" ? literalCode(node) : undefined;
}

function writtenCode(root: AstNode, { skipped, laws }: Marks, own?: AstNode): Written {
  const names = new Set<string>();
  const codeOf = (value: unknown): Code => {
    if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      return Array.flatMap(items, (item) =>
        isAstNode(item) && isErased(item) ? [] : [codeOf(item)],
      );
    }
    if (isAstNode(value)) {
      return nodeCode(value);
    }
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? value
      : null;
  };
  const fieldCode = (node: AstNode, key: string, value: unknown): ReadonlyArray<Code> => {
    if (value === undefined || value === null || value === false) {
      return [];
    }
    const name = key === "key" && KEYED.has(node.type) ? propertyName(node) : undefined;
    if (name !== undefined) {
      return [[key, name]];
    }
    if (key === "computed" && KEYED.has(node.type) && propertyName(node) !== undefined) {
      return [];
    }
    if (key === "optional" && !OPTIONAL_CODE.has(node.type)) {
      return [];
    }
    if (key === "property" && node.type === "MemberExpression" && node.computed !== true) {
      return [[key, single(value)?.name ?? null]];
    }
    return [[key, codeOf(value)]];
  };
  const nodeCode = (raw: AstNode): Code => {
    const node = unwrapped(raw);
    if (skipped.has(raw) || skipped.has(node)) {
      return ["locked"];
    }
    if (laws.has(node) && node !== own) {
      return ["law"];
    }
    if (isErased(node)) {
      return null;
    }
    const text = textCode(node);
    if (text !== undefined) {
      return text;
    }
    if (node.type === "Identifier" || node.type === "JSXIdentifier") {
      names.add(node.name ?? "");
    }
    const object = unwrap(node.object);
    if (
      node.type === "MemberExpression" &&
      node.computed !== true &&
      object?.type === "Identifier"
    ) {
      names.add(`${object.name ?? ""}.${node.property?.name ?? ""}`);
    }
    const fields = new Map<string, unknown>(nodeEntries(node));
    return [node.type, ...Array.flatMap(CODE_KEYS, (key) => fieldCode(node, key, fields.get(key)))];
  };
  return {
    text: Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(nodeCode(root)),
    ),
    names,
  };
}

function unwrapped(node: AstNode): AstNode {
  let current = node;
  while (current.type === "ParenthesizedExpression" || isValueWrapper(current)) {
    const inner = single(current.expression);
    if (inner === undefined) {
      return current;
    }
    current = inner;
  }
  return current;
}

function lockedNodes(calls: ReadonlyArray<AstNode>, program: AstNode): ReadonlySet<AstNode> {
  const lookup = constLookupOf(program);
  const found = new Set<AstNode>();
  for (const call of calls) {
    for (const option of UNLOCKED_OPTIONS) {
      const value = findStaticProperty(call.arguments?.[0], option, lookup);
      if (value.kind !== "found") {
        continue;
      }
      found.add(value.value);
      for (const text of option === "law" ? ["statement", "limits"] : []) {
        const field = findStaticProperty(value.value, text, lookup);
        if (field.kind === "found") {
          found.add(field.value);
        }
      }
    }
  }
  return found;
}

function holdsOne(node: AstNode, wanted: ReadonlySet<AstNode>): boolean {
  const { start = 0, end = 0 } = node;
  return Array.some([...wanted], (item) => (item.start ?? 0) >= start && (item.end ?? 0) <= end);
}

function fileCode(program: AstNode): FileCode {
  const calls = oraclePropertyCalls(program);
  const laws = new Set(calls);
  const declared = new Map<string, AstNode>();
  const loose: Array<AstNode> = [];
  for (const statement of programStatements(program)) {
    const node = String.startsWith("Export")(statement.type)
      ? single(statement.declaration)
      : statement;
    if (node === undefined || node.type === "ImportDeclaration" || isErased(node)) {
      continue;
    }
    if (node.type === "VariableDeclaration") {
      for (const declarator of node.declarations ?? []) {
        for (const name of patternNames(declarator.id)) {
          declared.set(name, declarator);
        }
      }
    } else if (single(node.id) !== undefined) {
      declared.set(node.id?.name ?? "", node);
    } else if (!holdsOne(node, laws)) {
      loose.push(node);
    }
    if (statement.type === "ExportDefaultDeclaration") {
      declared.set("default", node);
    }
  }
  return {
    declared,
    imported: new Set(importLinks(program).keys()),
    loose,
    marks: { skipped: lockedNodes(calls, program), laws },
    written: new Map(),
  };
}

export type LawBodies = {
  readonly hashOf: (path: string, program: AstNode, call: AstNode) => string;
};

export function lawBodies(load: LoadProgram): LawBodies {
  const files = new Map<string, FileCode | undefined>();

  const codeOf = (path: string, program?: AstNode): FileCode | undefined => {
    if (!files.has(path)) {
      const loaded = program ?? load(path);
      files.set(path, loaded === undefined ? undefined : fileCode(loaded));
    }
    return files.get(path);
  };

  const writtenOf = (file: FileCode, node: AstNode): Written => {
    const known = file.written.get(node);
    if (known !== undefined) {
      return known;
    }
    const written = writtenCode(node, file.marks);
    file.written.set(node, written);
    return written;
  };

  const unitOf = (path: string, name: string): Unit | undefined => {
    const file = codeOf(path);
    if (file?.declared.has(name) === true) {
      return { path, name };
    }
    const site =
      file?.imported.has(String.split(name, ".")[0] ?? "") === true
        ? importedSite(path, name, load)
        : undefined;
    return site !== undefined && isTestkitFile(site.path) ? site : undefined;
  };

  return {
    hashOf: (path, program, call) => {
      const file = codeOf(path, program);
      const statement = Option.getOrUndefined(
        Array.findFirst(programStatements(program), (node) => holdsOne(node, new Set([call]))),
      );
      if (file === undefined || statement === undefined) {
        return `${BODY_VERSION}-${String.slice(0, HASH_LENGTH)(sha256(""))}`;
      }
      const own = writtenCode(statement, file.marks, call);
      const texts = new Set([own.text]);
      const seen = new Set<string>();
      const queue: Array<Unit> = [];
      const reach = (from: string, names: ReadonlySet<string>): void => {
        for (const name of names) {
          const unit = unitOf(from, name);
          if (unit !== undefined && !seen.has(`${unit.path}#${unit.name}`)) {
            seen.add(`${unit.path}#${unit.name}`);
            queue.push(unit);
          }
        }
      };
      const add = (from: string, written: Written): void => {
        texts.add(written.text);
        reach(from, written.names);
      };
      reach(path, own.names);
      for (const node of file.loose) {
        add(path, writtenOf(file, node));
      }
      for (let unit = queue.shift(); unit !== undefined; unit = queue.shift()) {
        const source = codeOf(unit.path);
        const node = source?.declared.get(unit.name);
        if (source !== undefined && node !== undefined) {
          add(unit.path, writtenOf(source, node));
        }
      }
      return `${BODY_VERSION}-${String.slice(0, HASH_LENGTH)(sha256(...Array.sort([...texts], Order.String)))}`;
    },
  };
}

export const isBodyChanged: {
  (current: string): (locked: string | undefined) => boolean;
  (locked: string | undefined, current: string): boolean;
} = Function.dual(
  2,
  (locked: string | undefined, current: string): boolean =>
    locked !== undefined &&
    locked !== current &&
    String.split(locked, "-")[0] === String.split(current, "-")[0],
);
