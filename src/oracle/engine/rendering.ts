import { Array, Order, Record, Result, Schema, String } from "effect";
import { realClocks } from "./clocks.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const UUID_LENGTH = 36;
const LONGEST_TEXT = 4000;
const DEEPEST = 8;
const TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;

const startedAt = realClocks.time();

const noNames = () => ({ uuids: new Map<string, string>(), objects: new Map<object, string>() });

let names = noNames();

export const forgetNames = (): void => {
  names = noNames();
};

export const enterHistoryNames = (): (() => void) => {
  const outer = names;
  names = noNames();
  return () => {
    names = outer;
  };
};

const withoutUuids = (text: string): string => {
  if (text.length < UUID_LENGTH) {
    return text;
  }
  let out = "";
  let lastIndex = 0;
  for (const match of String.matchAll(UUID)(text)) {
    const index = match.index ?? lastIndex;
    const uuid = match[0];
    const key = String.toLowerCase(uuid);
    const name = names.uuids.get(key) ?? `uuid#${names.uuids.size}`;
    names.uuids.set(key, name);
    out += String.slice(lastIndex, index)(text) + name;
    lastIndex = index + uuid.length;
  }
  return out + String.slice(lastIndex)(text);
};

export const renderText = (text: string): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
      withoutUuids(String.slice(0, LONGEST_TEXT)(text)),
    ),
  );

const isAroundNow = (value: number): boolean =>
  Number.isInteger(value) && Math.abs(value - startedAt) < TEN_YEARS_MS;

export const renderNumber = (value: number): string => {
  if (isAroundNow(value)) {
    return "time";
  }
  return Object.is(value, -0) ? "-0" : globalThis.String(value);
};

const inherits = <Value extends object>(value: Value, base: unknown): boolean => {
  let prototype: unknown = Object.getPrototypeOf(value);
  while (prototype !== null && prototype !== base) {
    prototype = Object.getPrototypeOf(prototype);
  }
  return prototype === base;
};

type Printable = { readonly toJSON: () => object | string | number | boolean | null | undefined };

const isError = <Value extends object>(value: Value): value is Value & Error =>
  inherits(value, Error.prototype);

const isDate = <Value extends object>(value: Value): value is Value & Date =>
  inherits(value, Date.prototype);

const isMap = <Value extends object>(value: Value): value is Value & Map<unknown, unknown> =>
  inherits(value, Map.prototype);

const isSet = <Value extends object>(value: Value): value is Value & Set<unknown> =>
  inherits(value, Set.prototype);

const isBytes = <Value extends object>(value: Value): value is Value & Uint8Array =>
  ArrayBuffer.isView(value);

const isPrintable = <Value extends object>(value: Value): value is Value & Printable =>
  "toJSON" in value && typeof value.toJSON === "function";

const renderInstance = <Value extends object>(
  value: Value,
  render: (value: unknown) => string,
): string => {
  const name = value.constructor?.name ?? "anonymous";
  if (isPrintable(value)) {
    return `${name}(${render(value.toJSON())})`;
  }
  if (
    Symbol.toStringTag in value &&
    String.startsWith("Temporal.")(globalThis.String(value[Symbol.toStringTag]))
  ) {
    return `${name}(${globalThis.String(value)})`;
  }
  const known = names.objects.get(value) ?? `${name}#${names.objects.size}`;
  names.objects.set(value, known);
  return known;
};

const renderRecord = <Value extends object>(
  value: Value,
  render: (value: unknown) => string,
): string => {
  let text = "";
  for (const key of Array.sort(Record.keys(value), Order.String)) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    const isAccessor = property !== undefined && !("value" in property);
    text += `${key}:${isAccessor ? "accessor" : render(property?.value)},`;
  }
  return `${Object.getPrototypeOf(value) === null ? "null-proto" : "Object"}{${text}}`;
};

const renderObject = <Value extends object>(
  value: Value,
  seen: Set<object>,
  depth: number,
): string => {
  const inner = (part: unknown): string => renderAt(part, seen, depth + 1);
  if (Array.isArray(value)) {
    return `[${Array.join(Array.map(value, inner), ",")}]`;
  }
  if (isError(value)) {
    return `Error:${value.name}:${withoutUuids(value.message)}:${inner(value.cause)}`;
  }
  if (isDate(value)) {
    return `Date:${isAroundNow(value.getTime()) ? "time" : value.getTime()}`;
  }
  if (isMap(value)) {
    return `Map{${Array.join(
      Array.map([...value], ([key, entry]) => `${inner(key)}=>${inner(entry)}`),
      ",",
    )}}`;
  }
  if (isSet(value)) {
    return `Set{${Array.join(Array.map([...value], inner), ",")}}`;
  }
  if (isBytes(value)) {
    return `${value.constructor.name}(${Array.join(globalThis.Array.from(value, globalThis.String), ",")})`;
  }
  if ("then" in value && typeof value.then === "function") {
    return "Promise";
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? renderRecord(value, inner)
    : renderInstance(value, inner);
};

const renderOnce = <Value extends object>(
  value: Value,
  seen: Set<object>,
  depth: number,
): string => {
  if (seen.has(value)) {
    return "[cycle]";
  }
  seen.add(value);
  const text = renderObject(value, seen, depth);
  seen.delete(value);
  return text;
};

const renderAt = (value: unknown, seen: Set<object>, depth: number): string => {
  if (depth > DEEPEST) {
    return "…";
  }
  if (value === null || value === undefined) {
    return globalThis.String(value);
  }
  switch (typeof value) {
    case "number":
      return renderNumber(value);
    case "string":
      return renderText(value);
    case "boolean":
    case "bigint":
      return `${typeof value}:${value}`;
    case "symbol":
      return `symbol:${value.description ?? ""}`;
    case "function":
      return `fn:${value.name}`;
    default:
      return renderOnce(value, seen, depth);
  }
};

export const render = (value: unknown): string => renderAt(value, new Set(), 0);
