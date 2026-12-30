import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { uniteFeatures } from "./features";

type History = {
  readonly plan: ReadonlyArray<string>;
  readonly addOn: ReadonlyArray<string>;
};

const NAMES = ["audit", "export", "sso"];

oracleProperty({
  id: "entitlements/an-account-has-each-feature-once",
  law: {
    statement: "An Account has each feature of its Plan and its add-ons once, in name order.",
    authority: "packages/domains/entitlements/GLOSSARY.md, Grant",
    limits: "The catalog decides which features exist.",
  },
  owns: ["src/features.ts", "src/ports.ts"],
  histories: {
    arbitrary: fc.record({
      plan: fc.array(fc.constantFrom(...NAMES), { maxLength: 3 }),
      addOn: fc.array(fc.constantFrom(...NAMES), { maxLength: 3 }),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["shared"],
    constructed: [
      {
        name: "a feature in both",
        enters: ["shared"],
        build: (): History => ({ plan: ["sso", "export"], addOn: ["export", "audit"] }),
      },
    ],
  },
  model: ({ plan, addOn }) => NAMES.filter((name) => plan.includes(name) || addOn.includes(name)),
  reached: ({ plan, addOn }) => (plan.some((name) => addOn.includes(name)) ? ["shared"] : []),
  driver: ({ plan, addOn }, observe) => {
    observe(
      "features",
      uniteFeatures([
        { id: "team", features: [...plan], limits: new Map() },
        { id: "add-on", features: [...addOn], limits: new Map() },
      ]),
    );
  },
  check: (_history, seen, expected) =>
    differs("features", "once", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "repeats a feature",
      law: "once",
      history: { constructed: "a feature in both" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: ["export", "export"] })),
    },
  ],
});
