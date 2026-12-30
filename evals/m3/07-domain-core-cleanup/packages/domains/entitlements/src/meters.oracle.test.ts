import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { remainingOf } from "./meters";

type History = { readonly limit: number; readonly used: number | null };

oracleProperty({
  id: "entitlements/a-meter-never-goes-below-zero",
  law: {
    statement: "A Meter has its limit minus its use left, and at least zero.",
    authority: "packages/domains/entitlements/GLOSSARY.md, Meter",
    limits: "The ledger counts the use.",
  },
  owns: ["src/meters.ts"],
  histories: {
    arbitrary: fc.record({
      limit: fc.integer({ min: 0, max: 3 }),
      used: fc.option(fc.integer({ min: 0, max: 4 }), { nil: null }),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["left", "none"],
    constructed: [
      { name: "never used", enters: ["left"], build: (): History => ({ limit: 2, used: null }) },
      { name: "used past it", enters: ["none"], build: (): History => ({ limit: 2, used: 4 }) },
      { name: "one left", enters: ["left"], build: (): History => ({ limit: 2, used: 1 }) },
    ],
  },
  model: ({ limit, used }) => (used !== null && used > limit ? 0 : limit - (used ?? 0)),
  reached: ({ limit, used }) => [limit > (used ?? 0) ? "left" : "none"],
  driver: ({ limit, used }, observe) => {
    const totals = new Map(used === null ? [] : [["seats", used] as const]);
    observe("left", remainingOf(new Map([["seats", limit]]), totals).get("seats"));
  },
  check: (_history, seen, expected) => differs("left", "left", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "goes below zero",
      law: "left",
      history: { constructed: "used past it" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: -2 })),
    },
  ],
});
