import { Array, Function, Option, Result, Schema, String } from "effect";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AstNode } from "./ast.ts";
import { memberName, programStatements, propertyName, single, unwrap, walk } from "./ast.ts";
import { declarativeBindings } from "./declarative.ts";
import { importedEffectModule, importedValueNames } from "./declarative-imports.ts";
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

type Span = { readonly start: number; readonly end: number };

type FileMistakes = {
  readonly sites: ReadonlyArray<SchemaSite>;
  readonly skipSpans?: ReadonlyArray<Span>;
};

type SchemaMistakes = Readonly<Record<string, FileMistakes & { readonly hash: string }>>;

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

const SCHEMA_MAKERS: ReadonlySet<string> = new Set(["make", "makeEffect", "makeOption"]);

const TAKES_CONCURRENCY: ReadonlySet<string> = new Set([
  "all",
  "filter",
  "forEach",
  "partition",
  "validate",
]);

const TYPE_ONLY_STEPS: ReadonlySet<string> = new Set([
  "annotate",
  "annotateEncoded",
  "annotateKey",
  "brand",
  "describe",
  "mutable",
  "mutableKey",
  "readonlyKey",
]);

const SCHEMA_STEPS: ReadonlySet<string> = new Set([...TYPE_ONLY_STEPS, "check", "pipe"]);

const ANNOTATORS: ReadonlySet<string> = new Set(["annotate", "annotateEncoded", "annotateKey"]);

const DOC_ANNOTATION_KEYS: ReadonlySet<string> = new Set([
  "deprecated",
  "description",
  "documentation",
  "examples",
  "identifier",
  "summary",
  "title",
]);

type Reading = SchemaSource & {
  readonly namespaces: ReadonlySet<string>;
  readonly effects: ReadonlySet<string>;
  readonly isDeclared: (node: AstNode) => boolean;
  readonly imported: ReadonlySet<string>;
  readonly modules: ReadonlySet<string>;
  readonly classes: ReadonlyMap<string, AstNode>;
};

const namespaceImports = (program: AstNode): ReadonlySet<string> =>
  new Set(
    Array.flatMap(programStatements(program), ({ type, specifiers }) =>
      type === "ImportDeclaration"
        ? Array.flatMap(specifiers ?? [], (specifier) =>
            specifier?.type === "ImportNamespaceSpecifier" ? [specifier.local?.name ?? ""] : [],
          )
        : [],
    ),
  );

const superClasses = (program: AstNode): ReadonlyMap<string, AstNode> =>
  new Map(
    Array.flatMap(programStatements(program), (raw) => {
      const statement = single(raw.declaration) ?? raw;
      const superClass = single(statement.superClass);
      return statement.type === "ClassDeclaration" && superClass !== undefined
        ? [[statement.id?.name ?? "", superClass] as const]
        : [];
    }),
  );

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

const leavesSchema = (node: AstNode, { namespaces }: Reading): boolean => {
  const isCall = node.type === "CallExpression";
  const member = isCall ? unwrap(node.callee) : node;
  const name = memberName(member);
  if (name === undefined) {
    return false;
  }
  return namespaces.has(unwrap(member?.object)?.name ?? "")
    ? name === "toEncoderXml" || (name !== "make" && SCHEMA_RUNNER.test(name))
    : isCall && SCHEMA_MAKERS.has(name);
};

const hasSchemaRoot = (node: AstNode | null | undefined, reading: Reading): boolean => {
  const followed = new Set<AstNode>();
  let current = unwrap(node);
  while (current !== undefined && !followed.has(current) && !leavesSchema(current, reading)) {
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

const stepReceiver = (call: AstNode): AstNode | null | undefined => {
  const callee = unwrap(call.callee);
  return SCHEMA_STEPS.has(memberName(callee) ?? "") ? callee?.object : undefined;
};

const isNamedSchema = (node: AstNode | null | undefined, reading: Reading): boolean => {
  const followed = new Set<AstNode>();
  let current = unwrap(node);
  while (current !== undefined && !followed.has(current) && !leavesSchema(current, reading)) {
    followed.add(current);
    const name = current.type === "Identifier" ? (current.name ?? "") : "";
    const inModule = reading.modules.has(unwrap(current.object)?.name ?? "");
    if (inModule || (reading.imported.has(name) && !reading.modules.has(name))) {
      return true;
    }
    const superClass = reading.classes.get(name);
    if (superClass !== undefined) {
      return hasSchemaRoot(superClass, reading);
    }
    current = unwrap(
      current.type === "Identifier"
        ? reading.constOf(current)
        : current.type === "CallExpression"
          ? stepReceiver(current)
          : current.object,
    );
  }
  return false;
};

const annotatesSchema = (call: AstNode, reading: Reading): boolean => {
  const callee = unwrap(call.callee);
  return (
    reading.namespaces.size > 0 &&
    ANNOTATORS.has(memberName(callee) ?? "") &&
    argumentsOf(call).length === 1 &&
    (hasSchemaRoot(callee?.object, reading) ||
      reading.isDeclared(call) ||
      isNamedSchema(callee?.object, reading))
  );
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
  if (receiver === undefined || reading.namespaces.has(unwrap(receiver)?.name ?? "")) {
    return undefined;
  }
  if (annotatesSchema(call, reading)) {
    return [];
  }
  if (!(
    hasSchemaRoot(receiver, reading) || Array.some(args, (arg) => hasSchemaRoot(arg, reading))
  )) {
    return undefined;
  }
  switch (memberName(callee)) {
    case "annotate":
    case "annotateKey":
    case "annotateEncoded":
      return [];
    case "describe":
      return hasSchemaRoot(receiver, reading) ? [] : undefined;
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
  if (steps.has(node) || WHOLE_SCHEMAS.has(schema.name) || schema.name === "describe") {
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

const fieldsNamed = (
  node: AstNode | null | undefined,
  isNamed: (name: string) => boolean,
): ReadonlyArray<Span> => {
  const object = unwrap(node);
  return Array.flatMap(
    object?.type === "ObjectExpression" ? (object.properties ?? []) : [],
    (field) =>
      field?.type === "Property" && isNamed(propertyName(field) ?? "") ? [spanOf(field)] : [],
  );
};

const concurrencySpans = (call: AstNode, { effects }: Reading): ReadonlyArray<Span> => {
  const callee = unwrap(call.callee);
  const [, ...rest] = argumentsOf(call);
  return effects.has(unwrap(callee?.object)?.name ?? "") &&
    TAKES_CONCURRENCY.has(memberName(callee) ?? "")
    ? fieldsNamed(rest.at(-1), (name) => name === "concurrency")
    : [];
};

const documentationSpans = (call: AstNode, reading: Reading): ReadonlyArray<Span> => {
  const callee = unwrap(call.callee);
  const told = argumentsOf(call).at(-1);
  if (
    told !== undefined &&
    memberName(callee) === "describe" &&
    hasSchemaRoot(callee?.object, reading)
  ) {
    return [spanOf(told)];
  }
  return annotatesSchema(call, reading) || isFilter(call, reading)
    ? fieldsNamed(told, (key) => DOC_ANNOTATION_KEYS.has(key))
    : [];
};

export const schemaMistakes: {
  (code: string): (file: string) => FileMistakes;
  (file: string, code: string): FileMistakes;
} = Function.dual(2, (file: string, code: string): FileMistakes => {
  const program = parseProgram(file, code);
  const namespaces =
    program === undefined ? new Set<string>() : importedEffectModule(program, "Schema");
  const spans =
    program === undefined ? [] : declaredSpans(program, declarativeBindings(file, code));
  const effects =
    program === undefined ? new Set<string>() : importedEffectModule(program, "Effect");
  if (
    program === undefined ||
    (namespaces.size === 0 && effects.size === 0 && spans.length === 0)
  ) {
    return { sites: [] };
  }
  const consts = topLevelConsts(program);
  const reading: Reading = {
    namespaces,
    effects,
    textOf: (node) => String.slice(node.start, node.end)(code),
    constOf: (node) => consts.get(node?.name ?? ""),
    imported: importedValueNames(program),
    modules: namespaceImports(program),
    classes: superClasses(program),
    isDeclared: (node) =>
      Array.some(spans, ({ start, end }) => start <= (node.start ?? 0) && (node.end ?? 0) <= end),
  };
  const sites: Array<SchemaSite> = [];
  const skipSpans: Array<Span> = [];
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
      skipSpans.push(...concurrencySpans(node, reading), ...documentationSpans(node, reading));
    }
    return true;
  });
  return skipSpans.length > 0 ? { sites, skipSpans } : { sites };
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
    const found = schemaMistakes(file, code);
    if (found.sites.length > 0 || found.skipSpans !== undefined) {
      mistakes[source] = { hash: hashOf(code), ...found };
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
