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
    why: "A test file's name says what it proves: *.oracle.test.* states laws over pure behavior, *.contract.test.* checks a real boundary such as Postgres, HTTP, the filesystem, or a process, and *.e2e.test.* drives a running stack from a declared E2E workspace. Contract tests sit at the boundary: under src/repo or src/http in domain and vendor workspaces, under ui.serverPaths in app workspaces with a ui, and nowhere in shared workspaces. Shared test support lives in *.testkit.* files, which register no tests, so production files hold no test code.",
    ways: [
      {
        safety: "safe",
        text: "Rename a support module that registers no test to <name>.testkit.<ext>, and move a test registration out of a testkit into a test file that imports it.",
      },
      {
        safety: "care",
        text: "Rename a test that checks a real boundary to <name>.contract.test.<ext> and move it under the workspace's contract paths, or state pure behavior as laws in a <name>.oracle.test.<ext> file with oracleProperty.",
      },
      {
        safety: "care",
        text: "Move test code out of a production file into a test file, and its shared fixtures into a *.testkit.* file.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunsets.yaml entry whose waiveLint lists oracle/require-oracle-tests and the paths of a suite still being migrated.",
      },
    ],
    example: {
      finding: "packages/orders/src/orders.test.ts in a domain workspace",
      fixed:
        "packages/orders/src/orders.oracle.test.ts states the laws, and packages/orders/src/repo/orders.contract.test.ts checks the Postgres queries",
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
  "oracle/no-redundant-callee-law": {
    id: "oracle/no-redundant-callee-law",
    why: "@tanstack/oracles mutates the whole static call tree of every function a law owns, so a law that owns only helpers another law's function already calls in the same file repeats that law: it splits one module's promise into micro-laws a person must approve one by one.",
    ways: [
      {
        safety: "safe",
        text: "Fold the callee law into the law that owns its caller: move any promise its statement adds into the caller law's statement or model, delete the callee law, and let `starship oracle` confirm no mutant of the callee survives.",
      },
      {
        safety: "care",
        text: "When the helper is a rule of its own that other modules call, move it to its own module, such as <name>-rules.ts; a law that owns a function in another file than its caller is never flagged because a separate module states a separate promise.",
      },
      {
        safety: "person",
        text: "Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.",
      },
    ],
    example: {
      finding:
        'law "retry-delay" owns src/jobs-policy.ts#retryDelaySeconds, which settle calls, and law "settle" owns src/jobs-policy.ts#settle',
      fixed:
        'law "settle" owns src/jobs-policy.ts#settle and states the retry delay; "retry-delay" is gone',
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
