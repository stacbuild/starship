import { Array, Record } from "effect";
import { describe, expect, test } from "bun:test";

function entries(module: unknown): ReadonlyMap<string, unknown> {
  return typeof module === "object" && module !== null
    ? new Map(Record.toEntries(module))
    : new Map<string, unknown>();
}

function mismatched(
  expected: ReadonlyMap<string, unknown>,
  actual: ReadonlyMap<string, unknown>,
): ReadonlyArray<string> {
  return Array.flatMap([...expected], ([name, value]) =>
    actual.get(name) === value ? [] : [name],
  );
}

describe("@stacbuild/starship/oracle runtime facade", () => {
  test("re-exports every runtime export of @tanstack/oracles under the same name, except its fake clock, plus fast-check as fc", async () => {
    const facade = entries(await import("./index.ts"));
    expect(mismatched(entries(await import("@tanstack/oracles")), facade)).toEqual([
      "useOracleClock",
    ]);
    expect(mismatched(entries(await import("fast-check")), entries(facade.get("fc")))).toEqual([]);
  });

  test("route re-exports every browser-safe route helper", async () => {
    const route = entries(await import("./route.ts"));
    expect(mismatched(entries(await import("@tanstack/oracles/route")), route)).toEqual([]);
  });
});
