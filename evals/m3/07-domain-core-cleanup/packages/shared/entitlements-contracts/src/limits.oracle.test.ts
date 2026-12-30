import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { mergeLimits } from "./limits";

type History = {
  readonly planSeats: number;
  readonly addOnSeats: number | null;
  readonly exports: number;
};

oracleProperty({
  id: "entitlements-contracts/an-add-on-raises-a-limit",
  law: {
    statement: "An add-on adds its limits to the limits of the Plan, Meter by Meter.",
    authority: "packages/domains/entitlements/GLOSSARY.md, Plan",
    limits: "The catalog decides which limits each add-on has.",
  },
  owns: ["src/limits.ts"],
  histories: {
    arbitrary: fc.record({
      planSeats: fc.integer({ min: 0, max: 3 }),
      addOnSeats: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
      exports: fc.integer({ min: 0, max: 3 }),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["raised"],
    constructed: [
      {
        name: "two more seats",
        enters: ["raised"],
        build: (): History => ({ planSeats: 1, addOnSeats: 2, exports: 3 }),
      },
    ],
  },
  model: ({ planSeats, addOnSeats, exports }) => [
    ["seats", planSeats + (addOnSeats ?? 0)],
    ["exports", exports],
  ],
  reached: ({ addOnSeats }) => (addOnSeats === null ? [] : ["raised"]),
  driver: ({ planSeats, addOnSeats, exports }, observe) => {
    const plan = new Map([
      ["seats", planSeats],
      ["exports", exports],
    ]);
    const addOns = addOnSeats === null ? [] : [new Map([["seats", addOnSeats]])];
    observe("limits", [...mergeLimits([plan, ...addOns])]);
  },
  check: (_history, seen, expected) => differs("limits", "sum", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "drops the add-on",
      law: "sum",
      history: { constructed: "two more seats" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: [["seats", 1]] })),
    },
  ],
});
