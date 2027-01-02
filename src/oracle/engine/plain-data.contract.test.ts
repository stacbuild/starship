import { Array, Result, Schema, String } from "effect";
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { takePlain } from "./plain-data.ts";
import { forgetNames, render } from "./rendering.ts";

const UUID = "6f1c1a8e-2b7a-4c55-9d3e-0b7f3a1e9c42";
const OTHER_UUID = "0b7f3a1e-2b7a-4c55-9d3e-6f1c1a8e9c42";
const MANY = 40;

const rendered = (value: unknown): string => {
  forgetNames();
  return render(value);
};

const taken = (value: unknown, withText = true): ReturnType<typeof takePlain> => {
  forgetNames();
  return takePlain(value, withText);
};

type Nested = number | { readonly inner: Nested };

const nested = (depth: number): Nested => (depth === 0 ? 1 : { inner: nested(depth - 1) });

const shared = { id: UUID, at: 1 };

class Account {
  readonly id = 1;
}

const PLAIN: ReadonlyArray<unknown> = [
  undefined,
  null,
  true,
  "text",
  UUID,
  Number.NaN,
  0,
  -0,
  Date.now(),
  [],
  {},
  [1, [2, "a"], { b: null, a: undefined }],
  { z: OTHER_UUID, a: [UUID, `https://x.test/${String.toUpperCase(UUID)}`], when: Date.now() - 1 },
  Object.assign(Object.create(null), { key: "value" }),
  [shared, { again: shared }, shared],
  globalThis.Array.from({ length: MANY }, (_, index) => ({
    id: index % 2 === 0 ? UUID : OTHER_UUID,
    index,
  })),
  nested(8),
  nested(12),
];

const cycle: Array<unknown> = [1];
cycle.push(cycle);

const NOT_PLAIN: ReadonlyArray<unknown> = [
  () => 1,
  1n,
  Symbol("s"),
  new Account(),
  new Date(0),
  new Map(),
  new Uint8Array(2),
  Object.freeze({ a: 1 }),
  Object.defineProperty({}, "hidden", { value: 1 }),
  {
    get computed() {
      return 1;
    },
  },
  { [Symbol("key")]: 1 },
  new Proxy({}, {}),
  globalThis.Array.from({ length: 1 }).concat(globalThis.Array(2)),
  Object.assign([1], { name: "extra" }),
  cycle,
  nested(70),
];

describe("taking plain data in one walk", () => {
  test("copies a plain value and gives the text of the general rendering", () => {
    for (const value of PLAIN) {
      const copy = taken(value);
      expect(copy?.text).toBe(rendered(value));
      expect<unknown>(copy?.value).toStrictEqual(value);
      expect(typeof value === "object" && value !== null && copy?.value === value).toBe(false);
      expect(taken(value, false)).toStrictEqual({ value: copy?.value, text: "" });
    }
  });

  test("keeps the order of a record's keys, and one copy of a value that occurs twice", () => {
    const copy = taken({ z: 1, a: 2, m: 3 })?.value;
    expect(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(copy).pipe(
        Result.getOrThrow,
      ),
    ).toBe(
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ z: 1, a: 2, m: 3 }),
      ),
    );
    const twice = taken([shared, shared])?.value;
    expect(Array.isArray(twice) && twice[0] === twice[1]).toBe(true);
  });

  test("leaves every other value to the general path", () => {
    expect(Array.map(NOT_PLAIN, (value) => taken(value))).toEqual(
      Array.map(NOT_PLAIN, () => undefined),
    );
    expect(Array.map(NOT_PLAIN, (value) => taken([value]))).toEqual(
      Array.map(NOT_PLAIN, () => undefined),
    );
  });

  test("agrees with the general rendering on generated values", () => {
    const values = fc.sample(
      fc.anything({ withNullPrototype: true, withDate: true, withBigInt: true }),
      { seed: 1, numRuns: 2000 },
    );
    const plain = Array.flatMap(values, (value) => {
      const copy = taken(value);
      return copy === undefined ? [] : [{ value, copy }];
    });
    expect(plain.length).toBeGreaterThan(500);
    expect(Array.map(plain, ({ copy }) => copy.text)).toEqual(
      Array.map(plain, ({ value }) => rendered(value)),
    );
    expect<unknown>(Array.map(plain, ({ copy }) => copy.value)).toStrictEqual(
      Array.map(plain, ({ value }) => value),
    );
  });
});
