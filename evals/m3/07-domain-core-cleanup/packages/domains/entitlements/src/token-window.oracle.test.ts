import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { isTokenCurrent, tokenExpiry } from "./token-window";

type History = { readonly waited: number };

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 30);

oracleProperty({
  id: "entitlements/a-token-lasts-one-hour",
  law: {
    statement: "An Entitlement Token is valid for one hour.",
    authority: "packages/domains/entitlements/GLOSSARY.md, Entitlement Token",
    limits: "The signature check is outside this law.",
  },
  owns: ["src/token-window.ts"],
  histories: {
    arbitrary: fc.record({ waited: fc.constantFrom(0, HOUR - 1, HOUR, HOUR + 1) }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["valid", "expired"],
    constructed: [
      { name: "last moment", enters: ["valid"], build: (): History => ({ waited: HOUR - 1 }) },
      { name: "one hour later", enters: ["expired"], build: (): History => ({ waited: HOUR }) },
    ],
  },
  model: ({ waited }) => waited < HOUR,
  reached: ({ waited }) => [waited < HOUR ? "valid" : "expired"],
  driver: ({ waited }, observe) => {
    observe("valid", isTokenCurrent(tokenExpiry(NOW), NOW + waited));
  },
  check: (_history, seen, expected) => differs("valid", "hour", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "never expires",
      law: "hour",
      history: { constructed: "one hour later" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: true })),
    },
  ],
});
