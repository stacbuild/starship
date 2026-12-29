import { Array, Function, Option, Result, Schema, String } from "effect";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AstNode } from "./ast.ts";
import { memberName, programStatements, single, unwrap, walk } from "./ast.ts";
import { declarativeBindings } from "./declarative.ts";
import { importedEffectModule } from "./declarative-imports.ts";
import { parseProgram, topLevelConsts } from "./law-calls.ts";
import type { SchemaCall, SchemaMistake, SchemaSource } from "./schema-rewrites.ts";
import {
  checksGone,
  combinatorMistakes,
  filterMistakes,
  isFilterName,
  stepGone,
} from "./schema-rewrites.ts";

type SchemaSite = {
  readonly start: number;
  readonly end: number;
  readonly mistakes: ReadonlyArray<SchemaMistake>;
};

type SchemaMistakes = Readonly<
  Record<string, { readonly hash: string; readonly sites: ReadonlyArray<SchemaSite> }>
>;

export const SCHEMA_MISTAKES = "node_modules/.starship-oracle/schema-mistakes.json";

const WHOLE_SCHEMAS: ReadonlySet<string> = new Set([
  "Class",
  "Opaque",
  "Struct",
  "TaggedClass",
  "TaggedError",
  "TaggedStruct",
  "TaggedUnion",
  "declare",
  "suspend",
]);

const SCHEMA_RUNNER =
  /^(?:is|asserts|make(?:Sync|Option|Effect|Unsafe)?|(?:decode|encode)(?:Unknown)?(?:Sync|Effect|Promise|Option|Result|Exit))$/;

const TYPE_ONLY_STEPS: ReadonlySet<string> = new Set([
  "annotate",
  "annotateEncoded",
  "annotateKey",
  "brand",
  "mutable",
  "mutableKey",
  "readonlyKey",
]);

type Span = { readonly start: number; readonly end: number };

type Reading = SchemaSource & {
  readonly namespaces: ReadonlySet<string>;
  readonly effects: ReadonlySet<string>;
  readonly isDeclared: (node: AstNode) => boolean;
};

const argumentsOf = (call: AstNode): ReadonlyArray<AstNode> =>
  Array.flatMap(call.arguments ?? [], (argument) => (argument === null ? [] : [argument]));

const curriedCallee = (call: AstNode): AstNode | undefined => {
  let callee = unwrap(call.callee);
  while (callee?.type === "CallExpression") {
    callee = unwrap(callee.callee);
  }
  return callee;
};

const schemaCall = (
  node: AstNode | null | undefined,
  { namespaces }: Reading,
): SchemaCall | undefined => {
  const call = unwrap(node);
  const callee = call?.type === "CallExpression" ? curriedCallee(call) : undefined;
  const namespace = callee?.type === "MemberExpression" ? unwrap(callee.object)?.name : undefined;
  const name = memberName(callee);
  return call !== undefined &&
    name !== undefined &&
    namespace !== undefined &&
    namespaces.has(namespace)
    ? { namespace, name, args: argumentsOf(call) }
    : undefined;
};

const isFilter = (node: AstNode | null | undefined, reading: Reading): boolean => {
  const call = schemaCall(node, reading);
  return call !== undefined && isFilterName(call.name);
};

const hasSchemaRoot = (node: AstNode | null | undefined, reading: Reading): boolean => {
  const followed = new Set<AstNode>();
  let current = unwrap(node);
  while (current !== undefined && !followed.has(current)) {
    followed.add(current);
    if (current.type === "Identifier" && reading.namespaces.has(current.name ?? "")) {
      return true;
    }
    current = unwrap(
      current.type === "Identifier"
        ? reading.constOf(current)
        : current.type === "CallExpression"
          ? current.callee
          : current.object,
    );
  }
  return false;
};

const changesNothing = (step: AstNode, reading: Reading): boolean => {
  const call = schemaCall(step, reading);
  const name = call?.name ?? (hasSchemaRoot(step, reading) ? memberName(unwrap(step)) : undefined);
  return (
    name !== undefined &&
    (TYPE_ONLY_STEPS.has(name) ||
      (name === "check" && Array.every(call?.args ?? [], (check) => isFilter(check, reading))))
  );
};

const methodMistakes = (
  call: AstNode,
  reading: Reading,
): ReadonlyArray<SchemaMistake> | undefined => {
  const callee = unwrap(call.callee);
  const receiver = callee?.type === "MemberExpression" ? single(callee.object) : undefined;
  const args = argumentsOf(call);
  if (
    receiver === undefined ||
    reading.namespaces.has(unwrap(receiver)?.name ?? "") ||
    !(hasSchemaRoot(receiver, reading) || Array.some(args, (arg) => hasSchemaRoot(arg, reading)))
  ) {
    return undefined;
  }
  switch (memberName(callee)) {
    case "annotate":
    case "annotateKey":
    case "annotateEncoded":
      return [];
    case "check":
      return Array.every(args, (check) => isFilter(check, reading))
        ? []
        : [checksGone(reading.textOf(receiver))];
    case "pipe": {
      const dropped = Option.getOrUndefined(
        Array.findLast(args, (step) => !changesNothing(step, reading)),
      );
      const kept = Array.map(
        Array.filter(args, (step) => step !== dropped),
        reading.textOf,
      );
      return dropped === undefined ? [] : [stepGone(reading.textOf(receiver), kept)];
    }
    default:
      return undefined;
  }
};

const mistakesAt = (
  node: AstNode,
  steps: ReadonlySet<AstNode>,
  reading: Reading,
): ReadonlyArray<SchemaMistake> | undefined => {
  const schema = schemaCall(node, reading);
  if (schema === undefined) {
    const known = methodMistakes(node, reading);
    const isEffect = reading.effects.has(unwrap(unwrap(node.callee)?.object)?.name ?? "");
    return known ?? (reading.isDeclared(node) && !isEffect ? [] : undefined);
  }
  if (SCHEMA_RUNNER.test(schema.name)) {
    return undefined;
  }
  if (steps.has(node) || WHOLE_SCHEMAS.has(schema.name)) {
    return [];
  }
  return isFilterName(schema.name)
    ? filterMistakes(schema, reading)
    : (combinatorMistakes(schema, reading) ?? (reading.isDeclared(node) ? [] : undefined));
};

const spanOf = (node: AstNode): Span => ({ start: node.start ?? 0, end: node.end ?? 0 });

const declaredSpans = (program: AstNode, names: ReadonlySet<string>): ReadonlyArray<Span> =>
  Array.flatMap(programStatements(program), (raw) => {
    const statement = single(raw.declaration) ?? raw;
    const declared = statement.type === "ClassDeclaration" ? [statement] : statement.declarations;
    return Array.map(
      Array.filter(
        declared ?? [],
        ({ id }) => id?.type === "Identifier" && names.has(id.name ?? ""),
      ),
      spanOf,
    );
  });

const pipeSteps = (call: AstNode, reading: Reading): ReadonlyArray<AstNode> =>
  memberName(unwrap(call.callee)) === "pipe" && methodMistakes(call, reading) !== undefined
    ? argumentsOf(call)
    : [];

export const schemaSites: {
  (code: string): (file: string) => ReadonlyArray<SchemaSite>;
  (file: string, code: string): ReadonlyArray<SchemaSite>;
} = Function.dual(2, (file: string, code: string): ReadonlyArray<SchemaSite> => {
  const program = parseProgram(file, code);
  const namespaces =
    program === undefined ? new Set<string>() : importedEffectModule(program, "Schema");
  const spans =
    program === undefined ? [] : declaredSpans(program, declarativeBindings(file, code));
  if (program === undefined || (namespaces.size === 0 && spans.length === 0)) {
    return [];
  }
  const consts = topLevelConsts(program);
  const reading: Reading = {
    namespaces,
    effects: importedEffectModule(program, "Effect"),
    textOf: (node) => String.slice(node.start, node.end)(code),
    constOf: (node) => consts.get(node?.name ?? ""),
    isDeclared: (node) =>
      Array.some(spans, ({ start, end }) => start <= (node.start ?? 0) && (node.end ?? 0) <= end),
  };
  const sites: Array<SchemaSite> = [];
  const steps = new Set<AstNode>();
  walk(program, (node) => {
    if (node.type === "CallExpression") {
      for (const step of pipeSteps(node, reading)) {
        steps.add(step);
      }
      const mistakes = mistakesAt(node, steps, reading);
      if (mistakes !== undefined) {
        sites.push({ ...spanOf(node), mistakes });
      }
    }
    return true;
  });
  return sites;
});

const hashOf = (text: string): string => createHash("sha1").update(text).digest("hex");

export const writeSchemaMistakes: {
  (sources: ReadonlyArray<string>): (pkg: string) => void;
  (pkg: string, sources: ReadonlyArray<string>): void;
} = Function.dual(2, (pkg: string, sources: ReadonlyArray<string>): void => {
  const mistakes: Record<string, SchemaMistakes[string]> = {};
  for (const source of Array.filter(sources, (name) => existsSync(join(pkg, name)))) {
    const file = join(pkg, source);
    const code = readFileSync(file, "utf8");
    const sites = schemaSites(file, code);
    if (sites.length > 0) {
      mistakes[source] = { hash: hashOf(code), sites };
    }
  }
  const target = join(pkg, SCHEMA_MISTAKES);
  const writing = `${target}.${process.pid}`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(
    writing,
    Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(mistakes)),
  );
  renameSync(writing, target);
});
