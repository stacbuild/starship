import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Invite } from "./ports";
import { hasSeat } from "./seats";

type Kind = "open" | "redeemed" | "expired";
type History = { readonly invites: ReadonlyArray<Kind>; readonly seats: number };

const NOW = Date.UTC(2026, 11, 30);

const inviteOf = (kind: Kind): Invite => ({
  email: `${kind}@acme.test`,
  code: kind,
  expiresAt: kind === "open" ? NOW + 1 : NOW,
  redeemedAt: kind === "redeemed" ? NOW - 1 : null,
});

const predict = ({ invites, seats }: History) =>
  invites.reduce((left, kind) => (kind === "expired" ? left : left - 1), seats) > 0;

oracleProperty({
  id: "waitlist/open-and-redeemed-invites-hold-a-seat",
  law: {
    statement: "Each open or redeemed Invite holds one Seat. An expired Invite holds none.",
    authority: "packages/domains/waitlist/GLOSSARY.md, Seat",
    limits: "The caller decides how many Seats the release has.",
  },
  owns: ["src/seats.ts"],
  histories: {
    arbitrary: fc.record({
      invites: fc.array(fc.constantFrom<Kind>("open", "redeemed", "expired"), { maxLength: 3 }),
      seats: fc.integer({ min: 0, max: 3 }),
    }),
    fixedSeeds: [20261230],
    runs: 25,
    states: ["free", "full"],
    constructed: [
      {
        name: "expired invite frees its seat",
        enters: ["free"],
        build: (): History => ({ invites: ["redeemed", "expired"], seats: 2 }),
      },
      {
        name: "every seat taken",
        enters: ["full"],
        build: (): History => ({ invites: ["open", "redeemed"], seats: 2 }),
      },
    ],
  },
  model: predict,
  reached: (history) => [predict(history) ? "free" : "full"],
  driver: ({ invites, seats }, observe) => {
    observe("free", hasSeat(invites.map(inviteOf), seats, NOW));
  },
  check: (_history, seen, expected) => differs("free", "seats", seen[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "invites past the last seat",
      law: "seats",
      history: { constructed: "every seat taken" },
      corrupt: (seen) => seen.map((entry) => ({ ...entry, value: true })),
    },
  ],
});
