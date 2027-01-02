import { Array, Function, Option, Predicate } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, unwrapTypeWrappers } from "./ast.ts";
import { childNodes, isAstNode, walkAst } from "./branches.ts";
import { programBody } from "./exported-functions.ts";
import { patternNames } from "./file-anatomy.ts";

export type Kind =
  | "schema"
  | "maker"
  | "effectMaker"
  | "runner"
  | "effectRunner"
  | "constant"
  | "sibling"
  | "imported"
  | "parameter";

type Kinds = ReadonlyArray<Kind | undefined>;

export type Imported = {
  readonly specifier: string;
  readonly name: string | undefined;
  readonly kind: Kind | undefined;
};

export type Names = {
  readonly imports: ReadonlyMap<string, Imported>;
  readonly values: ReadonlyMap<string, AstNode>;
  readonly types: ReadonlySet<string>;
  readonly parameters: ReadonlySet<string>;
  readonly seen: ReadonlySet<string>;
  readonly inFunction: boolean;
};

const SCHEMA_MODULES: ReadonlySet<string> = new Set([
  "Schema",
  "SchemaTransformation",
  "SchemaGetter",
  "HttpApiSchema",
]);

export const isSchemaModule = (name: string): boolean => SCHEMA_MODULES.has(name);

const EFFECT_ENTRY = /^effect(?:\/(?:unstable\/)?(?:http-?api))?$/;

const EFFECT_MODULE = /^effect\/(?:.+\/)?(\w+)$/;

const SCHEMA_MAKER =
  /^(?:is|asserts|make(?:Sync|Option)|toFormatter|toEquivalence|(?:decode|encode)(?:Unknown)?(?:Exit|Option|Result|Sync))$/;

const SCHEMA_EFFECT_MAKER = /^(?:makeEffect|(?:decode|encode)(?:Unknown)?(?:Effect|Promise))$/;

const SCHEMA_METHODS: ReadonlyMap<string, Kind> = new Map([
  ...Array.map(
    [
      "annotate",
      "annotateKey",
      "annotateEncoded",
      "check",
      "describe",
      "extend",
      "mapElements",
      "mapFields",
      "mapMembers",
      "pick",
      "rebuild",
    ],
    (name): [string, Kind] => [name, "schema"],
  ),
  ["make", "runner"],
  ["makeSync", "runner"],
  ["makeOption", "runner"],
  ["makeEffect", "effectRunner"],
]);

const EFFECT_PROGRAMS: ReadonlySet<string> = new Set([
  "callback",
  "fn",
  "fnUntraced",
  "gen",
  "promise",
  "suspend",
  "sync",
  "try",
  "tryPromise",
]);

const CONSTANT_CLASSES: ReadonlySet<string> = new Set(["Map", "RegExp", "Set"]);

const CONSTANT_CALLS: ReadonlySet<string> = new Set(["RegExp", "Symbol", "Symbol.for"]);

const FREEZE = "Object.freeze";

const GLOBAL_CONSTANT = /^(?:undefined|NaN|Infinity|(?:Number|Math)\.[A-Z][A-Z0-9_]*)$/;

export const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "TSDeclareFunction",
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
]);

const isFixed = (kind: Kind | undefined): boolean =>
  kind === "constant" || kind === "sibling" || kind === "imported";

export function unwrapped(node: AstNode | null | undefined): AstNode | undefined {
  const value = unwrapTypeWrappers(node);
  return value?.type === "TSInstantiationExpression" ? unwrapped(value.expression) : value;
}

const isBound = (name: string, names: Names): boolean =>
  names.parameters.has(name) || names.imports.has(name) || names.values.has(name);

function globalName(node: AstNode | undefined, names: Names): string | undefined {
  if (node?.type === "Identifier") {
    return node.name === undefined || isBound(node.name, names) ? undefined : node.name;
  }
  if (node?.type !== "MemberExpression") {
    return undefined;
  }
  const holder = globalName(unwrapped(node.object), names);
  const member = memberName(node);
  return holder === undefined || member === undefined ? undefined : `${holder}.${member}`;
}

function importedPath({ specifier, name }: Imported): ReadonlyArray<string> | undefined {
  const own = name === undefined ? [] : [name];
  if (EFFECT_ENTRY.test(specifier)) {
    return own;
  }
  const module = EFFECT_MODULE.exec(specifier)?.[1];
  return module === undefined ? undefined : [module, ...own];
}

export const effectPath: {
  (names: Names): (node: AstNode | undefined) => ReadonlyArray<string> | undefined;
  (node: AstNode | undefined, names: Names): ReadonlyArray<string> | undefined;
} = Function.dual(
  2,
  (node: AstNode | undefined, names: Names): ReadonlyArray<string> | undefined => {
    if (node?.type === "Identifier") {
      const name = node.name ?? "";
      const imported = names.parameters.has(name) ? undefined : names.imports.get(name);
      return imported === undefined
        ? aliased(name, names, (value, inner) => effectPath(value, inner))
        : importedPath(imported);
    }
    const member = node?.type === "MemberExpression" ? memberName(node) : undefined;
    const holder = member === undefined ? undefined : effectPath(unwrapped(node?.object), names);
    return holder === undefined || member === undefined || holder.length > 1
      ? undefined
      : [...holder, member];
  },
);

function aliased<A>(
  name: string,
  names: Names,
  read: (value: AstNode, inner: Names) => A | undefined,
): A | undefined {
  const value =
    names.parameters.has(name) || names.seen.has(name)
      ? undefined
      : unwrapped(names.values.get(name));
  return value === undefined
    ? undefined
    : read(value, { ...names, seen: new Set([...names.seen, name]) });
}

function effectKind(path: ReadonlyArray<string>): Kind | undefined {
  const [module = "", member] = path;
  if (member === undefined || !SCHEMA_MODULES.has(module)) {
    return undefined;
  }
  if (module === "Schema" && SCHEMA_MAKER.test(member)) {
    return "maker";
  }
  return module === "Schema" && SCHEMA_EFFECT_MAKER.test(member) ? "effectMaker" : "schema";
}

function frozen(node: AstNode | undefined, names: Names): AstNode | undefined {
  return node?.type === "CallExpression" && globalName(unwrapped(node.callee), names) === FREEZE
    ? unwrapped(node.arguments?.[0])
    : node;
}

function propertyOf(
  node: AstNode | undefined,
  member: string,
  names: Names,
): { readonly value: AstNode; readonly names: Names } | undefined {
  const object = frozen(node, names);
  if (object?.type === "Identifier") {
    return aliased(object.name ?? "", names, (value, inner) => propertyOf(value, member, inner));
  }
  const property =
    object?.type === "ObjectExpression"
      ? Array.findLast(
          object.properties ?? [],
          (item) => item?.type === "Property" && propertyName(item.key) === member,
        )
      : Option.none();
  const value = Option.getOrUndefined(property)?.value;
  return isAstNode(value) ? { value, names } : undefined;
}

function importedNamespace(node: AstNode | undefined, names: Names): Kind | undefined {
  const name = node?.type === "Identifier" ? (node.name ?? "") : "";
  const imported = names.parameters.has(name) ? undefined : names.imports.get(name);
  return imported?.name === undefined ? originKind(imported, names) : undefined;
}

const originKind = (imported: Imported | undefined, names: Names): Kind | undefined =>
  names.inFunction && imported?.kind === "sibling" ? "imported" : imported?.kind;

function directMember(node: AstNode, names: Names): Kind | undefined {
  const holder = unwrapped(node.object);
  const member = memberName(node);
  if (member === undefined) {
    return undefined;
  }
  const property = propertyOf(holder, member, names);
  return property === undefined
    ? (effectKind(effectPath(node, names) ?? []) ?? importedNamespace(holder, names))
    : callableKind(property.value, property.names);
}

function memberKind(node: AstNode, names: Names): Kind | undefined {
  const member = memberName(node) ?? "";
  const property = propertyOf(unwrapped(node.object), member, names);
  if (property !== undefined) {
    return kindOf(property.value, property.names);
  }
  const direct = directMember(node, names);
  if (direct !== undefined || GLOBAL_CONSTANT.test(globalName(node, names) ?? "")) {
    return direct ?? "constant";
  }
  const holder = kindOf(node.object, names);
  if (holder === undefined || holder === "constant") {
    return holder;
  }
  return member === "pipe" ? undefined : (SCHEMA_METHODS.get(member) ?? holder);
}

function functionNames(fn: AstNode, names: Names): Names {
  const parameters = Array.flatMap(fn.params ?? [], patternNames);
  const body = isAstNode(fn.body) && fn.body.type === "BlockStatement" ? programBody(fn.body) : [];
  const locals = Array.flatMap(body, declaredValues);
  const own = new Set([...parameters, ...Array.map(locals, ([name]) => name)]);
  return {
    ...names,
    imports: new Map(Array.filter([...names.imports], ([name]) => !own.has(name))),
    values: new Map([...Array.filter([...names.values], ([name]) => !own.has(name)), ...locals]),
    parameters: new Set([
      ...Array.filter([...names.parameters], (name) => !own.has(name)),
      ...parameters,
    ]),
    seen: new Set(Array.filter([...names.seen], (name) => !own.has(name))),
    inFunction: true,
  };
}

function returnedValue(fn: AstNode): AstNode | undefined {
  if (!isAstNode(fn.body)) {
    return undefined;
  }
  if (fn.body.type !== "BlockStatement") {
    return unwrapped(fn.body);
  }
  const statements = programBody(fn.body);
  const last = statements.at(-1);
  return last?.type === "ReturnStatement" &&
    Array.every(
      statements.slice(0, -1),
      ({ type, kind }) => type === "VariableDeclaration" && kind === "const",
    )
    ? unwrapped(last.argument)
    : undefined;
}

function runsEffectProgram(fn: AstNode, names: Names): boolean {
  let found = false;
  walkAst(fn, (node) => {
    const [module, member] =
      node.type === "MemberExpression" ? (effectPath(node, names) ?? []) : [];
    found ||= module === "Effect" && EFFECT_PROGRAMS.has(member ?? "");
  });
  return found;
}

const RETURNED: Readonly<Partial<Record<Kind, Kind>>> = {
  schema: "schema",
  maker: "maker",
  effectMaker: "effectMaker",
  runner: "maker",
  effectRunner: "effectMaker",
  imported: "imported",
};

function functionKind(fn: AstNode, names: Names): Kind | undefined {
  const inner = functionNames(fn, names);
  const returned = returnedValue(fn);
  const kind = kindOf(returned, inner);
  const readsResult = kind === "imported" && returned?.type === "MemberExpression";
  return kind === undefined || readsResult || fn.async === true || runsEffectProgram(fn, inner)
    ? undefined
    : RETURNED[kind];
}

function callableKind(node: AstNode | null | undefined, names: Names): Kind | undefined {
  const value = unwrapped(node);
  switch (value?.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
      return functionKind(value, names);
    case "Identifier":
      return isBound(value.name ?? "", names) && names.values.has(value.name ?? "")
        ? aliased(value.name ?? "", names, callableKind)
        : kindOf(value, names);
    case "MemberExpression": {
      const member = memberName(value) ?? "";
      const holder = kindOf(value.object, names);
      return (
        directMember(value, names) ??
        (holder === undefined || holder === "constant" ? undefined : SCHEMA_METHODS.get(member))
      );
    }
    default:
      return kindOf(value, names);
  }
}

function calledKind(callee: Kind | undefined, args: Kinds): Kind | undefined {
  switch (callee) {
    case "schema":
    case "sibling":
      return callee;
    case "maker":
      return "runner";
    case "effectMaker":
      return "effectRunner";
    case "runner":
      return Array.every(args, isFixed) ? "constant" : undefined;
    case "imported":
      return Array.every(args, Predicate.isNotUndefined) ? "imported" : undefined;
    default:
      return undefined;
  }
}

const pipedKind = (
  first: Kind | undefined,
  steps: ReadonlyArray<AstNode | null>,
  names: Names,
): Kind | undefined =>
  Array.reduce(steps, first, (piped, step) =>
    piped === undefined ? undefined : calledKind(callableKind(step, names), [piped]),
  );

function isPipe(callee: AstNode | undefined, names: Names): boolean {
  const path = effectPath(callee, names) ?? [];
  return path.at(-1) === "pipe" && (path.length === 1 || path[0] === "Function");
}

function callKind(call: AstNode, names: Names): Kind | undefined {
  const callee = unwrapped(call.callee);
  const args = call.arguments ?? [];
  const global = globalName(callee, names);
  if (global !== undefined) {
    return global === FREEZE
      ? kindOf(args[0], names)
      : constantOf(CONSTANT_CALLS.has(global) ? args : undefined, names);
  }
  if (isPipe(callee, names)) {
    return pipedKind(kindOf(args[0], names), args.slice(1), names);
  }
  if (callee?.type === "MemberExpression" && memberName(callee) === "pipe") {
    return pipedKind(kindOf(callee.object, names), args, names);
  }
  return calledKind(
    callableKind(callee, names),
    Array.map(args, (arg) => kindOf(arg, names)),
  );
}

function constantOf(
  parts: ReadonlyArray<AstNode | null> | undefined,
  names: Names,
): Kind | undefined {
  return parts !== undefined &&
    Array.every(parts, (part) => part === null || kindOf(part, names) !== undefined)
    ? "constant"
    : undefined;
}

function computedKind(
  operands: ReadonlyArray<AstNode | null | undefined>,
  names: Names,
): Kind | undefined {
  return Array.every(operands, (operand) => isFixed(kindOf(operand, names)))
    ? "constant"
    : undefined;
}

function isSchemaClassMember(member: AstNode, names: Names): boolean {
  switch (member.type) {
    case "MethodDefinition":
      return member.kind === "get" && propertyName(member.key) === "message";
    case "StaticBlock":
      return false;
    case "PropertyDefinition":
    case "AccessorProperty":
      return !isAstNode(member.value) || kindOf(member.value, names) !== undefined;
    default:
      return true;
  }
}

function classKind(node: AstNode, names: Names): Kind | undefined {
  const base = kindOf(node.superClass, names);
  const members = isAstNode(node.body) ? programBody(node.body) : [];
  return (base === "schema" || base === "sibling" || base === "imported") &&
    Array.every(members, (member) => isSchemaClassMember(member, names))
    ? "schema"
    : undefined;
}

function identifierKind(node: AstNode, names: Names): Kind | undefined {
  const name = node.name ?? "";
  if (names.parameters.has(name)) {
    return "parameter";
  }
  const imported = names.imports.get(name);
  if (imported !== undefined) {
    return effectKind(importedPath(imported) ?? []) ?? originKind(imported, names);
  }
  const value = names.values.get(name);
  if (value === undefined) {
    return GLOBAL_CONSTANT.test(name) ? "constant" : undefined;
  }
  return names.seen.has(name) && value.type === "ClassDeclaration"
    ? "schema"
    : aliased(name, names, kindOf);
}

export const kindOf: {
  (names: Names): (node: AstNode | null | undefined) => Kind | undefined;
  (node: AstNode | null | undefined, names: Names): Kind | undefined;
} = Function.dual(2, (node: AstNode | null | undefined, names: Names): Kind | undefined => {
  const value = unwrapped(node);
  switch (value?.type) {
    case "Literal":
    case "TSEnumDeclaration":
      return "constant";
    case "TemplateLiteral":
      return computedKind(
        Array.filter(childNodes(value), ({ type }) => type !== "TemplateElement"),
        names,
      );
    case "UnaryExpression":
      return computedKind([value.argument], names);
    case "BinaryExpression":
      return computedKind([value.left, value.right], names);
    case "ArrayExpression":
      return constantOf(value.elements, names);
    case "ObjectExpression":
      return constantOf(value.properties, names);
    case "Property":
      return isAstNode(value.value) ? kindOf(value.value, names) : undefined;
    case "SpreadElement":
      return kindOf(value.argument, names);
    case "NewExpression":
      return constantOf(
        CONSTANT_CLASSES.has(globalName(unwrapped(value.callee), names) ?? "")
          ? value.arguments
          : undefined,
        names,
      );
    case "ThisExpression":
      return "schema";
    case "Identifier":
      return identifierKind(value, names);
    case "MemberExpression":
      return memberKind(value, names);
    case "CallExpression":
      return callKind(value, names);
    case "ArrowFunctionExpression":
      return functionKind(value, names);
    case "ClassDeclaration":
    case "ClassExpression":
      return classKind(value, names);
    default:
      return undefined;
  }
});

export function declaredValues(statement: AstNode): ReadonlyArray<readonly [string, AstNode]> {
  switch (statement.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration":
      return isAstNode(statement.declaration) ? declaredValues(statement.declaration) : [];
    case "VariableDeclaration":
      return statement.kind === "const"
        ? Array.flatMap(statement.declarations ?? [], (item) => {
            const init = item?.init ?? undefined;
            return init === undefined
              ? []
              : Array.map(patternNames(item?.id), (name): [string, AstNode] => [name, init]);
          })
        : [];
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
      return statement.id?.name === undefined ? [] : [[statement.id.name, statement]];
    default:
      return [];
  }
}
