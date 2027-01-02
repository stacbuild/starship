import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { expiryAfter, isExpired } from "./invite-window";

type History = { readonly days: number; readonly waited: number; readonly redeemed: boolean };

const DAY = 24 * 60 * 60 * 1000;
const SENT = Date.UTC(2026, 11, 30);

oracleProperty({
  id: "waitlist/an-invite-expires-at-the-end-of-its-window",
  law: {
    statement: "An open Invite expires after its number of days. A redeemed Invite never expires.",
    authority: "packages/domains/waitlist/GLOSSARY.md, Invite",
    limits: "The caller decides how many days the window has.",
  },
  owns: ["src/invite-window.ts", "src/ports.ts"],
  histories: {
    arbitrary: fc.record({
      days: fc.integer({ min: 1, max: 3 }),
      waited: fc.constantFrom(-1, 0, 1),
      redeemed: fc.boolean(),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["expired", "open"],
    constructed: [
      {
        name: "last moment",
        enters: ["expired"],
        build: (): History => ({ days: 2, waited: 0, redeemed: false }),
      },
      {
        name: "one millisecond left",
        enters: ["open"],
        build: (): History => ({ days: 2, waited: -1, redeemed: false }),
      },
      {
        name: "redeemed in time",
        enters: ["open"],
        build: (): History => ({ days: 2, waited: 1, redeemed: true }),
      },
    ],
  },
  model: ({ waited, redeemed }) => (waited >= 0 && !redeemed ? "expired" : "open"),
  reached: ({ waited, redeemed }) => [waited >= 0 && !redeemed ? "expired" : "open"],
  driver: ({ days, waited, redeemed }, observe) => {
    const invite = {
      email: "ada@acme.test",
      code: "code",
      expiresAt: expiryAfter(SENT, days),
      redeemedAt: redeemed ? SENT : null,
    };
    observe("state", isExpired(invite, SENT + days * DAY + waited) ? "expired" : "open");
  },
  check: (_history, seen, expected) => differs("state", "window", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "keeps the code open",
      law: "window",
      history: { constructed: "last moment" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: "open" })),
    },
  ],
});
