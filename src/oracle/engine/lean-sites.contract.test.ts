import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import mutationSwitch from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";
import type { InstrumentedSites } from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";
import { createLeanSites } from "./lean-sites.ts";

const BUDGET = 1000;
const OPERANDS = [0, -0, 1, 2, Number.NaN, 1n, "", "a", "b", "1", true, false];
const VALUES = [undefined, null, ...OPERANDS, [], {}];
const OPERATORS = ["===", "!==", "<", "<=", ">", ">="];
const SITE = 1;
const OTHER_SITE = 2;
const ACTIVE = [null, SITE, OTHER_SITE];

type Calls = (sites: InstrumentedSites) => ReadonlyArray<unknown>;

const original = (active: number | null): InstrumentedSites =>
  mutationSwitch({
    active,
    hit: () => undefined,
    infect: () => undefined,
    operand: () => undefined,
    outcome: () => undefined,
  });

const lean = (active: number | null): InstrumentedSites => {
  const switched = createLeanSites();
  switched.reset(active, BUDGET, new Set());
  switched.begin();
  return switched.sites;
};

const answersOf = (sites: InstrumentedSites, calls: Calls): ReadonlyArray<unknown> => {
  try {
    return calls(sites);
  } catch (error) {
    return [String(error)];
  }
};

const answers = (sites: typeof lean, histories: ReadonlyArray<Calls>) =>
  Array.map(histories, (calls) =>
    Array.map(ACTIVE, (active) => [...answersOf(sites(active), calls)]),
  );

describe("the lean mutant switch", () => {
  test("compares, negates, and chooses as the original does, for each mutant", () => {
    const histories: ReadonlyArray<Calls> = [
      ...Array.map(
        OPERANDS,
        (a): Calls =>
          ({ cmp }) =>
            Array.flatMap(OPERATORS, (operator) =>
              Array.map(OPERANDS, (b) => cmp(SITE, a, b, operator)),
            ),
      ),
      ...Array.map(VALUES, (value): Calls => ({ m, v, not, cond }) => [
        m(SITE),
        v(value),
        not(SITE, value),
        cond(SITE, OTHER_SITE, value),
      ]),
      ({ b }) => [b(SITE, true), b(SITE, false)],
    ];
    expect(answers(lean, histories)).toEqual(answers(original, histories));
  });

  test("reads an optional chain as the original does, past a link or a call that never ran", () => {
    const histories = Array.flatMap(VALUES, (value): ReadonlyArray<Calls> => [
      ({ chain }) => [chain(SITE, value), chain(OTHER_SITE, value, SITE)],
      ({ chain, open, ran }) => {
        open("call");
        ran("call");
        return [chain(SITE, value), chain(OTHER_SITE, value, "call")];
      },
      ({ chain, open }) => {
        open("call");
        return [chain(OTHER_SITE, value, "call"), chain(SITE, value, "never opened")];
      },
    ]);
    expect(answers(lean, histories)).toEqual(answers(original, histories));
  });

  test("counts a test's site calls without the probe sites, and stops a loop that outruns the budget", () => {
    const { sites, begin, end, spun, reset } = createLeanSites();
    reset(null, 2, new Set([OTHER_SITE]));
    sites.m(SITE);
    begin();
    sites.m(SITE);
    sites.m(OTHER_SITE);
    sites.not(SITE, true);
    expect(spun()).toBe(false);
    expect(end()).toBe(2);

    begin();
    const loop = (): void => {
      for (;;) {
        sites.m(SITE);
      }
    };
    expect(loop).toThrow("call budget ran out");
    expect(spun()).toBe(true);
    expect(() => sites.m(SITE)).toThrow("call budget ran out");
    reset(null, 2, new Set());
    expect(spun()).toBe(false);
  });
});
