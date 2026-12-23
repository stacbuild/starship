import type { AstNode } from "./ast.ts";
import { memberName, unwrap } from "./ast.ts";

export type SchemaMistake = {
  readonly operator: string;
  readonly replacement: string;
};

export type SchemaSource = {
  readonly textOf: (node: AstNode) => string;
  readonly constOf: (node: AstNode | undefined) => AstNode | undefined;
};

export type SchemaCall = {
  readonly namespace: string;
  readonly name: string;
  readonly args: ReadonlyArray<AstNode>;
};

type Rewrite = (call: SchemaCall, source: SchemaSource) => ReadonlyArray<SchemaMistake>;

const LIMITS: ReadonlyMap<string, string> = new Map(
  ["", "BigInt", "Date", "BigDecimal"].flatMap((kind) =>
    ["isGreaterThan", "isLessThan"].flatMap((name): ReadonlyArray<[string, string]> => [
      [`${name}${kind}`, `${name}OrEqualTo${kind}`],
      [`${name}OrEqualTo${kind}`, `${name}${kind}`],
    ]),
  ),
);

const SIZES = /^is(?<bound>Min|Max)(?:Length|Size|Properties|CodePoints)$/;

const FILTERS = /^(?:is[A-Z]\w*|makeFilter|makeFilterGroup|makeIs[A-Z]\w*)$/;

const NOT_FILTERS: ReadonlySet<string> = new Set(["isSchema", "isSchemaError"]);

const ANYTHING: ReadonlySet<string> = new Set(["Any", "Json", "MutableJson", "Unknown"]);

const LITERAL_TYPES: ReadonlyMap<string, string> = new Map([
  ["string", "String"],
  ["number", "Number"],
  ["boolean", "Boolean"],
  ["bigint", "BigInt"],
]);

const mistake = (operator: string, replacement: string): SchemaMistake => ({
  operator: `schema-${operator}`,
  replacement,
});

const elementsOf = (
  node: AstNode | undefined,
  { constOf }: SchemaSource,
): ReadonlyArray<AstNode> | undefined => {
  const inner = unwrap(node);
  const array = inner?.type === "Identifier" ? unwrap(constOf(inner)) : inner;
  return array?.type === "ArrayExpression"
    ? (array.elements ?? []).flatMap((element) => element ?? [])
    : undefined;
};

const withoutLast = (
  { namespace, name, args }: SchemaCall,
  source: SchemaSource,
): string | undefined => {
  const [members, ...rest] = args;
  if (members === undefined) {
    return undefined;
  }
  const elements = elementsOf(members, source);
  if (elements !== undefined && elements.length < 2) {
    return undefined;
  }
  const kept =
    elements === undefined
      ? `${source.textOf(members)}.slice(0, -1)`
      : `[${elements.slice(0, -1).map(source.textOf).join(", ")}]`;
  return `${namespace}.${name}(${[kept, ...rest.map(source.textOf)].join(", ")})`;
};

const isAnything = (node: AstNode | undefined, namespace: string): boolean => {
  const inner = unwrap(node);
  const object = inner?.type === "MemberExpression" ? unwrap(inner.object) : undefined;
  return object?.name === namespace && ANYTHING.has(memberName(inner) ?? "");
};

const innerOnly: Rewrite = ({ args: [inner] }, { textOf }) =>
  inner === undefined ? [] : [mistake("wrapper-gone", textOf(inner))];

const anyLiteral: Rewrite = ({ namespace, args: [literal] }) => {
  const value = unwrap(literal);
  if (value === undefined || (value.type === "Literal" && value.value === null)) {
    return [];
  }
  const type = value.type === "Literal" ? LITERAL_TYPES.get(typeof value.value) : undefined;
  return [mistake("any-value", `${namespace}.${type ?? "Unknown"}`)];
};

const memberGone: Rewrite = (call, source) => {
  const text = withoutLast(call, source);
  return text === undefined ? [] : [mistake("member-gone", text)];
};

const literals: Rewrite = (call, source) => {
  const elements = elementsOf(call.args[0], source);
  return elements?.length === 1
    ? anyLiteral({ ...call, args: elements }, source)
    : memberGone(call, source);
};

const looseItems: Rewrite = ({ namespace, name, args: [item] }) =>
  isAnything(item, namespace)
    ? []
    : [mistake("any-value", `${namespace}.${name}(${namespace}.Unknown)`)];

const plainArray: Rewrite = ({ namespace, args }, { textOf }) => [
  mistake("limit-gone", `${namespace}.Array(${args.map(textOf).join(", ")})`),
];

const looseValues: Rewrite = ({ namespace, args: [key, value] }, { textOf }) => {
  if (key === undefined) {
    return [];
  }
  return isAnything(value, namespace)
    ? isAnyKey(key, namespace)
      ? []
      : [mistake("any-value", `${namespace}.Record(${namespace}.String, ${namespace}.Unknown)`)]
    : [mistake("any-value", `${namespace}.Record(${textOf(key)}, ${namespace}.Unknown)`)];
};

const isAnyKey = (node: AstNode, namespace: string): boolean => {
  const inner = unwrap(node);
  return unwrap(inner?.object)?.name === namespace && memberName(inner) === "String";
};

const looseLast: Rewrite = ({ namespace, args: [items] }, source) => {
  const elements = elementsOf(items, source);
  const last = elements?.at(-1);
  if (elements === undefined || last === undefined || isAnything(last, namespace)) {
    return [];
  }
  const kept = [...elements.slice(0, -1).map(source.textOf), `${namespace}.Unknown`];
  return [mistake("any-value", `${namespace}.Tuple([${kept.join(", ")}])`)];
};

const REWRITES: ReadonlyMap<string, Rewrite> = new Map<string, Rewrite>([
  ["optional", innerOnly],
  ["optionalKey", innerOnly],
  ["NullOr", innerOnly],
  ["NullishOr", innerOnly],
  ["UndefinedOr", innerOnly],
  ["StructWithRest", innerOnly],
  ["TupleWithRest", innerOnly],
  ["Literal", anyLiteral],
  ["Literals", literals],
  ["Union", memberGone],
  ["Array", looseItems],
  ["ReadonlySet", looseItems],
  ["NonEmptyArray", plainArray],
  ["UniqueArray", plainArray],
  ["Record", looseValues],
  ["Tuple", looseLast],
  ["TemplateLiteral", ({ namespace }) => [mistake("any-value", `${namespace}.String`)]],
]);

const ANCHORS: ReadonlyArray<{ readonly at: RegExp; readonly operator: string }> = [
  { at: /^\^/, operator: "pattern-start" },
  { at: /(?<!(?:^|[^\\])\\(?:\\\\)*)\$$/, operator: "pattern-end" },
];

const PATTERN = /^\/(?<source>.*)\/(?<flags>[a-z]*)$/s;

const withoutAnchors: Rewrite = ({ namespace, name, args: [pattern, ...rest] }, source) => {
  const literal = unwrap(pattern);
  const written = literal?.type === "Identifier" ? unwrap(source.constOf(literal)) : literal;
  const parts =
    written?.type === "Literal" ? PATTERN.exec(source.textOf(written))?.groups : undefined;
  const text = parts?.["source"];
  return text === undefined
    ? []
    : ANCHORS.flatMap(({ at, operator }) => {
        if (!at.test(text)) {
          return [];
        }
        const loose = text.replace(at, "");
        const loosened = `/${loose === "" ? "(?:)" : loose}/${parts?.["flags"] ?? ""}`;
        const args = [loosened, ...rest.map(source.textOf)].join(", ");
        return [mistake(operator, `${namespace}.${name}(${args})`)];
      });
};

const shiftedBy = (node: AstNode, step: 1 | -1, { textOf }: SchemaSource): string => {
  const inner = unwrap(node);
  return inner?.type === "Literal" && typeof inner.value === "number"
    ? String(inner.value + step)
    : `(${textOf(node)}) ${step === 1 ? "+" : "-"} 1`;
};

export const isFilterName = (name: string): boolean => FILTERS.test(name) && !NOT_FILTERS.has(name);

export const filterMistakes = (
  call: SchemaCall,
  source: SchemaSource,
): ReadonlyArray<SchemaMistake> => {
  const { namespace, name, args } = call;
  const [first, ...rest] = args;
  const limit = LIMITS.get(name);
  if (limit !== undefined) {
    return [mistake("limit-moved", `${namespace}.${limit}(${args.map(source.textOf).join(", ")})`)];
  }
  const bound = SIZES.exec(name)?.groups?.["bound"];
  if (bound !== undefined && first !== undefined) {
    if (bound === "Min" && unwrap(first)?.value === 0) {
      return [];
    }
    const moved = shiftedBy(first, bound === "Min" ? -1 : 1, source);
    const text = [moved, ...rest.map(source.textOf)].join(", ");
    return [mistake("limit-moved", `${namespace}.${name}(${text})`)];
  }
  const unanchored = name === "isPattern" ? withoutAnchors(call, source) : [];
  return unanchored.length > 0
    ? unanchored
    : [mistake("check-gone", `${namespace}.makeFilter(() => true)`)];
};

export const combinatorMistakes = (
  call: SchemaCall,
  source: SchemaSource,
): ReadonlyArray<SchemaMistake> | undefined => REWRITES.get(call.name)?.(call, source);

export const checksGone = (receiver: string): SchemaMistake => mistake("check-gone", receiver);

export const stepGone = (receiver: string, kept: ReadonlyArray<string>): SchemaMistake =>
  mistake("step-gone", kept.length === 0 ? receiver : `${receiver}.pipe(${kept.join(", ")})`);
