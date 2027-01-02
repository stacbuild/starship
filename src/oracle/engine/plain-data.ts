import { Array, Function, Order, String } from "effect";
import { types } from "node:util";
import { renderNumber, renderText } from "./rendering.ts";

type Plain = string | number | boolean | null | undefined | ReadonlyArray<Plain> | PlainRecord;
type PlainRecord = { readonly [key: string]: Plain };
type Taken = { readonly value: Plain; readonly text: string };

type Walked = { readonly constructor?: unknown };

type Met = {
  readonly value: Walked;
  readonly depth: number;
  readonly start: number;
  copy: Plain;
  isWhole: boolean;
  end: number;
  height: number;
};

const NOT_PLAIN = Symbol("not plain");
const DEEPEST_RENDERED = 8;
const DEEPEST_TAKEN = 64;
const SHORTER_THAN_UUID = 36;
const FIRST_TIME = 1e11;
const LAST_TIME = 1e14;

const { getOwnPropertyDescriptor, getPrototypeOf, prototype: OBJECT, setPrototypeOf } = Object;
const { ownKeys } = Reflect;
const { isArray, prototype: ARRAY } = globalThis.Array;
const { isProxy } = types;
const { stringify } = JSON;

const FEW = 16;

let met: Array<Met> = [];
let metByValue = new Map<Walked, Met>();
let text = "";
let deepest = 0;
let renders = true;

const findMet = (value: Walked): Met | undefined => {
  if (met.length > FEW) {
    return metByValue.get(value);
  }
  for (const known of met) {
    if (known.value === value) {
      return known;
    }
  }
  return undefined;
};

const meet = (value: Walked, depth: number): Met => {
  const mine = {
    value,
    depth,
    start: text.length,
    copy: undefined,
    isWhole: false,
    end: 0,
    height: 0,
  };
  met.push(mine);
  if (met.length === FEW + 1) {
    metByValue = new Map(Array.map(met, (known) => [known.value, known]));
  } else if (met.length > FEW) {
    metByValue.set(value, mine);
  }
  return mine;
};

const isUsual = (property: PropertyDescriptor): boolean =>
  "value" in property &&
  property.enumerable === true &&
  property.writable === true &&
  property.configurable === true;

const takeArray = (value: ReadonlyArray<unknown>, depth: number): Plain | typeof NOT_PLAIN => {
  const { length } = value;
  if (getPrototypeOf(value) !== ARRAY || ownKeys(value).length !== length + 1) {
    return NOT_PLAIN;
  }
  const isShown = renders && depth <= DEEPEST_RENDERED;
  const copy: Array<Plain> = [];
  text += isShown ? "[" : "";
  for (let index = 0; index < length; index += 1) {
    const property = getOwnPropertyDescriptor(value, index);
    if (property === undefined || !isUsual(property)) {
      return NOT_PLAIN;
    }
    if (isShown && index > 0) {
      text += ",";
    }
    const entry = take(property.value, depth + 1);
    if (entry === NOT_PLAIN) {
      return NOT_PLAIN;
    }
    copy.push(entry);
  }
  text += isShown ? "]" : "";
  return copy;
};

const namesOf = (value: Walked): ReadonlyArray<string> | undefined => {
  const names: Array<string> = [];
  for (const key of ownKeys(value)) {
    if (typeof key !== "string" || key === "__proto__") {
      return undefined;
    }
    names.push(key);
  }
  return names;
};

const isSorted = (names: ReadonlyArray<string>): boolean => {
  for (let index = 1; index < names.length; index += 1) {
    if ((names[index] ?? "") < (names[index - 1] ?? "")) {
      return false;
    }
  }
  return true;
};

const takeRecord = (value: Walked, depth: number): Plain | typeof NOT_PLAIN => {
  const prototype: unknown = getPrototypeOf(value);
  const names = prototype === OBJECT || prototype === null ? namesOf(value) : undefined;
  if (names === undefined) {
    return NOT_PLAIN;
  }
  const copy: Record<string, Plain> = {};
  if (prototype === null) {
    setPrototypeOf(copy, null);
  }
  const inOrder = !renders || isSorted(names);
  if (!inOrder) {
    for (const name of names) {
      copy[name] = undefined;
    }
  }
  const isShown = renders && depth <= DEEPEST_RENDERED;
  if (isShown) {
    text += prototype === null ? "null-proto{" : "Object{";
  }
  for (const name of inOrder ? names : Array.sort(names, Order.String)) {
    const property = getOwnPropertyDescriptor(value, name);
    if (property === undefined || !isUsual(property)) {
      return NOT_PLAIN;
    }
    text += isShown ? `${name}:` : "";
    const entry = take(property.value, depth + 1);
    if (entry === NOT_PLAIN) {
      return NOT_PLAIN;
    }
    text += isShown ? "," : "";
    copy[name] = entry;
  }
  text += isShown ? "}" : "";
  return copy;
};

const takeAgain = (known: Met, depth: number): Plain | typeof NOT_PLAIN => {
  const { copy, isWhole, start, end, height } = known;
  if (!isWhole || Math.max(depth, known.depth) + height > DEEPEST_RENDERED) {
    return NOT_PLAIN;
  }
  deepest = Math.max(deepest, depth + height);
  text += renders ? String.slice(start, end)(text) : "";
  return copy;
};

const takeObject = (value: Walked, depth: number): Plain | typeof NOT_PLAIN => {
  const known = findMet(value);
  if (known !== undefined) {
    return takeAgain(known, depth);
  }
  if (isProxy(value)) {
    return NOT_PLAIN;
  }
  const mine = meet(value, depth);
  const outer = deepest;
  deepest = depth;
  const copy = isArray(value) ? takeArray(value, depth) : takeRecord(value, depth);
  if (copy === NOT_PLAIN) {
    return NOT_PLAIN;
  }
  mine.copy = copy;
  mine.isWhole = true;
  mine.end = text.length;
  mine.height = deepest - depth;
  deepest = Math.max(outer, deepest);
  return copy;
};

const renderPrimitive = (value: string | number | boolean | null | undefined): string => {
  switch (typeof value) {
    case "string":
      return value.length < SHORTER_THAN_UUID ? stringify(value) : renderText(value);
    case "number": {
      const isSpecial = value === 0 || (value > FIRST_TIME && value < LAST_TIME);
      return isSpecial ? renderNumber(value) : globalThis.String(value);
    }
    case "boolean":
      return value ? "boolean:true" : "boolean:false";
    default:
      return value === null ? "null" : "undefined";
  }
};

const take = (value: unknown, depth: number): Plain | typeof NOT_PLAIN => {
  if (depth > deepest) {
    deepest = depth;
  }
  if (renders && depth === DEEPEST_RENDERED + 1) {
    text += "…";
  }
  switch (typeof value) {
    case "string":
    case "number":
    case "boolean":
    case "undefined":
      if (renders && depth <= DEEPEST_RENDERED) {
        text += renderPrimitive(value);
      }
      return value;
    case "object":
      if (value === null) {
        text += renders && depth <= DEEPEST_RENDERED ? "null" : "";
        return value;
      }
      return depth > DEEPEST_TAKEN ? NOT_PLAIN : takeObject(value, depth);
    default:
      return NOT_PLAIN;
  }
};

export const takePlain: {
  (withText: boolean): (value: unknown) => Taken | undefined;
  (value: unknown, withText: boolean): Taken | undefined;
} = Function.dual(2, (value: unknown, withText: boolean): Taken | undefined => {
  met = [];
  text = "";
  deepest = 0;
  renders = withText;
  const copy = take(value, 0);
  return copy === NOT_PLAIN ? undefined : { value: copy, text };
});
