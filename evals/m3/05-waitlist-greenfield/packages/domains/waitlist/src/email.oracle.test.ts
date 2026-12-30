import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { normalizeEmail } from "./email";

type History = { readonly name: string; readonly spaces: number; readonly shout: boolean };

oracleProperty({
  id: "waitlist/an-email-has-one-spelling",
  law: {
    statement: "The Waitlist reads an email address without its outer spaces and its case.",
    authority: "packages/domains/waitlist/GLOSSARY.md, Entry",
    limits: "The Waitlist does not check that the address can receive mail.",
  },
  owns: ["src/email.ts"],
  histories: {
    arbitrary: fc.record({
      name: fc.constantFrom("ada", "grace"),
      spaces: fc.integer({ min: 0, max: 2 }),
      shout: fc.boolean(),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["respelled"],
    constructed: [
      {
        name: "capitals and spaces",
        enters: ["respelled"],
        build: (): History => ({ name: "ada", spaces: 2, shout: true }),
      },
    ],
  },
  model: ({ name }) => `${name}@acme.test`,
  reached: ({ spaces, shout }) => (spaces > 0 || shout ? ["respelled"] : []),
  driver: ({ name, spaces, shout }, observe) => {
    const written = `${name}@acme.test`;
    const pad = " ".repeat(spaces);
    observe("email", normalizeEmail(`${pad}${shout ? written.toUpperCase() : written}${pad}`));
  },
  check: (_history, seen, expected) =>
    differs("email", "one spelling", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "keeps the capitals",
      law: "one spelling",
      history: { constructed: "capitals and spaces" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: "ADA@ACME.TEST" })),
    },
  ],
});
