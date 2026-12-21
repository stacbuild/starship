export type OracleFixSafety = "safe" | "care" | "person";

export type OracleFixWay = {
  readonly safety: OracleFixSafety;
  readonly text: string;
};

export type OracleRuleMeta = {
  readonly id: string;
  readonly why: string;
  readonly ways: readonly [OracleFixWay, ...Array<OracleFixWay>];
  readonly example?: { readonly finding: string; readonly fixed: string };
};

export const ORACLE_RULE_META = {
  "oracle/no-direct-tanstack": {
    id: "oracle/no-direct-tanstack",
    why: "@stacbuild/starship/oracle wraps the oracle runtime, fast-check, and Vitest in the versions its peer dependencies allow and the gap check and lint rules expect, so every oracle file imports them through it.",
    ways: [{ safety: "safe", text: "Import the same names from @stacbuild/starship/oracle." }],
    example: {
      finding: 'import fc from "fast-check"',
      fixed: 'import { fc } from "@stacbuild/starship/oracle"',
    },
  },
  "oracle/no-unit-test": {
    id: "oracle/no-unit-test",
    why: "An oracle file states laws through oracleProperty, so its campaigns, replay, reach, and calibration cover every test it registers.",
    ways: [
      { safety: "care", text: "Turn the example into a fixed history of an oracleProperty." },
      { safety: "safe", text: "Move the unit test out of the *.oracle.test.ts file." },
    ],
    example: {
      finding: 'it("clamps to the maximum", ...) in clamp.oracle.test.ts',
      fixed: "oracleProperty(CLAMP_LAW, { fixed: [{ input: 11 }], ... })",
    },
  },
  "oracle/oracle-property-only": {
    id: "oracle/oracle-property-only",
    why: "Raw fast-check campaigns skip oracleProperty's fixed and random campaigns, replay, reach, and calibration.",
    ways: [{ safety: "care", text: "State the law as an oracleProperty." }],
    example: {
      finding: "fc.assert(fc.property(fc.integer(), check))",
      fixed: "oracleProperty(LAW, { arbitrary: fc.integer(), ... })",
    },
  },
  "oracle/pure-model": {
    id: "oracle/pure-model",
    why: "An oracle's expected answer is a pure function of the plan and the trace, so a failure replays exactly.",
    ways: [
      { safety: "care", text: "Derive the value from the history instead of ambient state." },
      { safety: "care", text: "Record the value as an observation in the driver." },
    ],
    example: {
      finding: "expected: () => Date.now() + plan.delay",
      fixed: "expected: (plan, trace) => trace.startedAt + plan.delay",
    },
  },
  "oracle/replayable-seed": {
    id: "oracle/replayable-seed",
    why: "Seeds come from the replay variables or fixedSeeds, so the printed replay line reproduces any failure.",
    ways: [
      {
        safety: "safe",
        text: "Declare fixed seeds in fixedSeeds or with oracleFixedSeed(<number>).",
      },
    ],
    example: {
      finding: "seed: 42 inside the oracle file",
      fixed: "fixedSeeds: [oracleFixedSeed(42)]",
    },
  },
  "oracle/probe-form": {
    id: "oracle/probe-form",
    why: "Probes use the one form a production build strips and the gap check recognizes, so they cost nothing in production and always count.",
    ways: [{ safety: "safe", text: "Write the probe as globalThis.__oracleProbe?.(id, value)." }],
    example: {
      finding: "const probe = globalThis.__oracleProbe; probe?.(id, true)",
      fixed: "globalThis.__oracleProbe?.(id, true)",
    },
  },
  "oracle/require-oracle-tests": {
    id: "oracle/require-oracle-tests",
    why: "Packages of the oracle-only kinds prove their behavior with oracle laws, and the oracle-or-smoke kinds add real-runtime smoke tests, so no ordinary unit test hides there.",
    ways: [
      {
        safety: "care",
        text: "State the behavior in a *.oracle.test.ts file with oracleProperty.",
      },
      {
        safety: "care",
        text: "Keep real-runtime checks in a *.smoke.test.ts file where the kind allows it.",
      },
      {
        safety: "person",
        text: "Ask the owner to list a legacy suite under frozen while it migrates.",
      },
    ],
    example: {
      finding: "packages/orders/src/orders.test.ts in a domain package",
      fixed: "packages/orders/src/orders.oracle.test.ts states the laws",
    },
  },
  "oracle/law-concise": {
    id: "oracle/law-concise",
    why: "A person approves every law in oracles.lock, and a law statement past a few sentences hides its promise in mechanics no reviewer can check at a glance.",
    ways: [
      {
        safety: "care",
        text: "Restate the promise in three to five sentences in the GLOSSARY.md domain terms.",
      },
      {
        safety: "care",
        text: "Move histories, mechanics, and edge lists into the model, the constructed histories, or limits.",
      },
      {
        safety: "person",
        text: "Show the shorter law to the developer before running `starship oracle lock`.",
      },
    ],
    example: {
      finding: "This law.statement has 1240 characters, over the 750-character limit.",
      fixed:
        "statement: For every order, a refund returns the paid amount once and never more than was paid.",
    },
  },
  "oracle/no-fake-attribution": {
    id: "oracle/no-fake-attribution",
    why: "An agent cannot prove who approved a law, so a person's name or GitHub login in authority fabricates review that oracles.lock records instead.",
    ways: [
      {
        safety: "safe",
        text: "Point authority at where the rule is written: GLOSSARY.md, a CONTEXT.md, an ADR, or an external spec.",
      },
      {
        safety: "person",
        text: "Ask the developer to write an undocumented decision into GLOSSARY.md, a CONTEXT.md, or an ADR first.",
      },
    ],
    example: {
      finding:
        'authority: "Decision by Ada (GitHub ada), 2026-01-02: refunds never exceed payment"',
      fixed: 'authority: "packages/orders/CONTEXT.md, Refunds"',
    },
  },
} satisfies { readonly [id: string]: OracleRuleMeta };

export type OracleRuleId = keyof typeof ORACLE_RULE_META;

export function formatOracleMessage(detail: string, meta: OracleRuleMeta): string {
  return `${detail} (run \`starship explain ${meta.id}\`)`;
}

export function oracleMessage(detail: string, id: OracleRuleId): string {
  return formatOracleMessage(detail, ORACLE_RULE_META[id]);
}
