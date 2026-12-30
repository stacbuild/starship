import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { usageLabel } from "./usage-label";

type History = { readonly used: number; readonly limit: number };

oracleProperty({
  id: "entitlements-contracts/a-label-says-when-nothing-is-left",
  law: {
    statement: "The usage label counts the used part of a limit and says when none is left.",
    authority: "packages/domains/entitlements/GLOSSARY.md, Meter",
    limits: "The label is in English only, because the web app has no translations.",
  },
  owns: ["src/usage-label.ts"],
  histories: {
    arbitrary: fc.record({
      used: fc.integer({ min: 0, max: 3 }),
      limit: fc.integer({ min: 0, max: 3 }),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["left", "none"],
    constructed: [
      { name: "last seat used", enters: ["none"], build: (): History => ({ used: 2, limit: 2 }) },
      { name: "one seat left", enters: ["left"], build: (): History => ({ used: 1, limit: 2 }) },
    ],
  },
  model: ({ used, limit }) => `${used} of ${limit} used${limit - used > 0 ? "" : ", none left"}`,
  reached: ({ used, limit }) => [limit - used > 0 ? "left" : "none"],
  driver: (history, observe) => {
    observe("label", usageLabel(history));
  },
  check: (_history, seen, expected) => differs("label", "label", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "hides the end",
      law: "label",
      history: { constructed: "last seat used" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: "2 of 2 used" })),
    },
  ],
});
