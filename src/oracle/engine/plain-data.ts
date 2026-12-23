import { types } from "node:util";
import { renderNumber, renderText } from "./rendering.ts";

type Plain = string | number | boolean | null | undefined | ReadonlyArray<Plain> | PlainRecord;
type PlainRecord = { readonly [key: string]: Plain };
type Taken = { readonly value: Plain; readonly text: string };

const NOT_PLAIN = Symbol("not plain");
const DEEPEST = 7;
const LISTED = 16;
const SHORTER_THAN_UUID = 36;
const FIRST_TIME = 1e11;
const LAST_TIME = 1e14;

const { getOwnPropertyDescriptor, getPrototypeOf, prototype: OBJECT } = Object;
const { ownKeys } = Reflect;
const { isArray, prototype: ARRAY } = Array;
const { isProxy } = types;
const { stringify } = JSON;

const listed: Array<object | undefined> = Array.from({ length: LISTED });
const others = new Set<object>();
let count = 0;
let text = "";

const isRepeated = <Value extends object>(value: Value): boolean => {
  for (let index = 0; index < count; index += 1) {
    if (listed[index] === value) {
      return true;
    }
  }
  if (count < LISTED) {
    listed[count] = value;
    count += 1;
    return false;
  }
  const repeated = others.has(value);
  others.add(value);
  return repeated;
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
  const copy: Array<Plain> = [];
  text += "[";
  for (let index = 0; index < length; index += 1) {
    const property = getOwnPropertyDescriptor(value, index);
    if (property === undefined || !isUsual(property)) {
      return NOT_PLAIN;
    }
    if (index > 0) {
      text += ",";
    }
    const entry = take(property.value, depth + 1);
    if (entry === NOT_PLAIN) {
      return NOT_PLAIN;
    }
    copy.push(entry);
  }
  text += "]";
  return copy;
};

const takeRecord = <Value extends object>(
  value: Value,
  depth: number,
): Plain | typeof NOT_PLAIN => {
  if (getPrototypeOf(value) !== OBJECT) {
    return NOT_PLAIN;
  }
  const names: Array<string> = [];
  let sorted = true;
  let previous = "";
  for (const key of ownKeys(value)) {
    if (typeof key !== "string" || key === "__proto__") {
      return NOT_PLAIN;
    }
    sorted &&= previous <= key;
    previous = key;
    names.push(key);
  }
  const copy: Record<string, Plain> = {};
  if (!sorted) {
    for (const name of names) {
      copy[name] = undefined;
    }
    names.sort();
  }
  text += "Object{";
  for (const name of names) {
    const property = getOwnPropertyDescriptor(value, name);
    if (property === undefined || !isUsual(property)) {
      return NOT_PLAIN;
    }
    text += name;
    text += ":";
    const entry = take(property.value, depth + 1);
    if (entry === NOT_PLAIN) {
      return NOT_PLAIN;
    }
    text += ",";
    copy[name] = entry;
  }
  text += "}";
  return copy;
};

const take = (value: unknown, depth: number): Plain | typeof NOT_PLAIN => {
  if (typeof value === "string") {
    text += value.length < SHORTER_THAN_UUID ? stringify(value) : renderText(value);
    return value;
  }
  if (typeof value === "number") {
    const special = value === 0 || (value > FIRST_TIME && value < LAST_TIME);
    text += special ? renderNumber(value) : String(value);
    return value;
  }
  if (value === null || value === undefined) {
    text += value === null ? "null" : "undefined";
    return value;
  }
  if (typeof value === "boolean") {
    text += value ? "boolean:true" : "boolean:false";
    return value;
  }
  if (typeof value !== "object" || depth > DEEPEST || isProxy(value) || isRepeated(value)) {
    return NOT_PLAIN;
  }
  return isArray(value) ? takeArray(value, depth) : takeRecord(value, depth);
};

export const takePlain = (value: unknown): Taken | undefined => {
  count = 0;
  others.clear();
  text = "";
  const copy = take(value, 0);
  return copy === NOT_PLAIN ? undefined : { value: copy, text };
};
