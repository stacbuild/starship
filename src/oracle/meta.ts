import { Function } from "effect";
import { DEFAULT_MAX_STATEMENT_CHARS } from "../core/index.ts";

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
    why: "@stacbuild/starship/oracle wraps the oracle runtime and fast-check in the versions its peer dependencies allow and the gap check and lint rules expect, so every oracle file imports them through it.",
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
    why: "A test file's name says what it proves: *.oracle.test.* states laws over pure behavior, *.contract.test.* checks a real boundary such as Postgres, HTTP, the filesystem, or a process, or the presentation code in the browser files of a ui workspace, and *.e2e.test.* drives a running stack from a declared E2E workspace. Contract tests go anywhere in service, ui, platform, and tooling workspaces, and under src/repo or src/http in domain and vendor workspaces. They go in src/reads, src/parsers, src/drivers, or src/schemas only where the workspace turns that directory on, and nowhere else in shared workspaces. Starship.thinShell({ checkUiBrowserPureModules: true }) keeps the contract tests of a ui workspace under ui.serverPaths. Service and ui workspaces hold no oracle test, because business logic belongs in a package an oracle can own. Shared test support lives in *.testkit.* files, which register no tests, so production files hold no test code.",
    ways: [
      {
        safety: "safe",
        text: "Rename a support module that registers no test to <name>.testkit.<ext>, and move a test registration out of a testkit into a test file that imports it.",
      },
      {
        safety: "care",
        text: "Rename a test that checks a real boundary to <name>.contract.test.<ext> and move it under the workspace's contract paths, or state pure behavior as laws in a <name>.oracle.test.<ext> file with oracleProperty. In a service or ui workspace, move the business logic and its oracle into a domain, vendor, platform, or shared package first. A test of the formatting, copy, or visual tokens in a ui stays there as a contract test, unless checkUiBrowserPureModules is true.",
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
      finding: `This law.statement has ${DEFAULT_MAX_STATEMENT_CHARS + 490} characters, over the ${DEFAULT_MAX_STATEMENT_CHARS}-character limit.`,
      fixed: "statement: A refund returns the paid amount once. It never exceeds that amount.",
    },
  },
  "oracle/no-fake-attribution": {
    id: "oracle/no-fake-attribution",
    why: "An agent cannot prove who approved a law, so a person's name or GitHub login in authority fabricates review that oracles.lock records instead.",
    ways: [
      {
        safety: "safe",
        text: "Point authority at where the rule is written: GLOSSARY.md, an ADR, or an external spec.",
      },
      {
        safety: "person",
        text: "Ask the developer to write an undocumented decision into GLOSSARY.md or an ADR first.",
      },
    ],
    example: {
      finding:
        'authority: "Decision by Ada (GitHub ada), 2026-01-02: refunds never exceed payment"',
      fixed: 'authority: "packages/orders/GLOSSARY.md, Refund"',
    },
  },
  "oracle/no-readme-authority": {
    id: "oracle/no-readme-authority",
    why: "A README that a package writes about itself is not an independent authority. The author writes it next to the law, so the two agree even when both are wrong, and it becomes a second rulebook beside oracles.lock.",
    ways: [
      {
        safety: "care",
        text: "Cite a source that already exists: an upstream spec, an issue or ticket, an external standard or contract, or the GLOSSARY.md definition of the term, which holds nouns and scope only.",
      },
      {
        safety: "care",
        text: "Delete the README rules that the law already states. Do NOT create a new ADR or Markdown doc to restate behavioral rules that oracles.lock already owns: that is the same README under another name.",
      },
      {
        safety: "person",
        text: "When only the README states the rule, ask a person for the authoritative source and cite that.",
      },
    ],
    example: {
      finding: 'authority: "packages/membership/README.md, A check of the bios"',
      fixed: 'authority: "GLOSSARY.md, Verification Code"',
    },
  },
  "oracle/law-readability": {
    id: "oracle/law-readability",
    why: "A person approves every law in oracles.lock, often without the code open. Keeping each law inline in the oracle file in short active sentences and bullets lets them check each promise at a glance; imported or computed laws, formulas, proof preambles, passive verbs that hide who acts, and internal names hide the promise or make them read the implementation first.",
    ways: [
      {
        safety: "safe",
        text: "Write `law`, `law.statement`, and any `law.limits` inline in the oracle file or as top-level `const` literals there instead of importing or computing them, so lint and `starship oracle lock` can read them.",
      },
      {
        safety: "care",
        text: "Write one promise per sentence or `- ` bullet, in at most 20 words, with the actor first: `A refund returns the paid amount once.` A state (`the code is expired`) or an ability (`the bio cannot be read`) needs no actor.",
      },
      {
        safety: "care",
        text: "Say formulas in words and replace internal names with the GLOSSARY.md term.",
      },
      {
        safety: "person",
        text: "Ask the owner to add a public protocol or product name to Starship.oracle({ allowTerms }).",
      },
    ],
    example: {
      finding:
        "For every order, refundMinor <= paidMinor; repeated requests are ignored by the ledger.",
      fixed: "A refund never exceeds the paid amount. The ledger ignores a repeated request.",
    },
  },
  "oracle/no-declaration-only-law": {
    id: "oracle/no-declaration-only-law",
    why: "Event constants, a Schema.Struct without checks, and static Layer wiring decide nothing. A law over them repeats the declaration, catches no defect, and gives a person one more law to approve. An HttpApiSchema annotation such as HttpApiSchema.status(404) is a wire contract, so a law may own it. Strict ownership already treats the standard declarative forms as code that needs no owner, so listing one next to real logic claims coverage the law cannot give.",
    ways: [
      {
        safety: "safe",
        text: "Remove the declarative entry from owns when the law also owns logic. Delete the law when it owns nothing else.",
      },
      {
        safety: "care",
        text: "When strict ownership then reports the code as unowned, replace the custom wrapper factory with a standard declarative form: Schema.TaggedStruct, Schema.Struct, or a static Layer.mergeAll or Layer.provideMerge over named Layers.",
      },
      {
        safety: "care",
        text: "When the law states a real decision, own the function that makes it. Never add a branch or a function to a declaration to satisfy this rule.",
      },
      {
        safety: "person",
        text: "Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.",
      },
    ],
    example: {
      finding:
        'law "two-events" owns src/events.ts, which only holds `event<Started>()("verification.started")`',
      fixed:
        'src/events.ts holds `Schema.TaggedStruct("verification.started", { requestId: Schema.String })`, and "two-events" is gone',
    },
  },
  "oracle/no-redundant-callee-law": {
    id: "oracle/no-redundant-callee-law",
    why: "A law on a workflow already promises what the helpers it calls do. A second law that owns only those helpers, in the same file or in a module the workflow imports, repeats that promise and gives a person one more law to approve. @tanstack/oracles mutates the whole static call tree of an owned function; a whole-file owns entry covers only that file's own functions.",
    ways: [
      {
        safety: "safe",
        text: "Fold the callee law into the law that owns its caller: move any promise its statement adds into the caller law's statement or model, delete the callee law, and let `starship oracle` confirm no mutant of the callee survives.",
      },
      {
        safety: "safe",
        text: "When the caller law owns a whole file and the helper lives in another one, add the helper to the caller law's owns list before you delete the callee law.",
      },
      {
        safety: "care",
        text: "When the module is a rule several workflows share, such as a glob matcher, let its one law own the whole file. A whole-file owns entry passes when two or more other laws reach the file, or when package.json exports the file or something in it.",
      },
      {
        safety: "person",
        text: "Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.",
      },
    ],
    example: {
      finding:
        'law "partner-check" owns src/admin-rules.ts#approvalPartner, and law "admin" owns src/admin.ts, which imports and calls it',
      fixed:
        'law "admin" owns src/admin.ts and src/admin-rules.ts#approvalPartner and states the partner check; "partner-check" is gone',
    },
  },
  "oracle/no-sibling-law-sprawl": {
    id: "oracle/no-sibling-law-sprawl",
    why: "Several short laws over one harness, one small module, or a handful of tiny files split a single promise into pieces a person approves one by one, and each piece reruns the same campaign. A law whose files or functions other laws already own adds a review and no coverage. Four or more laws that each own only the same src/file.ts#symbol split one function into pieces, so they fail at any file size and statement length. One law with a headline that names the whole capability and plain rules under it reads better and runs once. Laws of different features are never compared, and a shared package may keep a law per small helper unless those laws name one feature.",
    ways: [
      {
        safety: "care",
        text: "Consolidate the laws that state one capability: rewrite them as one cohesive headline and plain rules without repetition, and keep every state, constructed history, and calibration. Never paste unrelated bullets onto an unrelated headline.",
      },
      {
        safety: "care",
        text: "Move the rules of a few tiny helpers into the law of the workflow that calls them, and rewrite its headline so the first line still names the whole law.",
      },
      {
        safety: "care",
        text: "When two laws over a larger module state different workflows, give each its own driver or owns list so each harness covers one workflow.",
      },
      {
        safety: "person",
        text: "Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.",
      },
    ],
    example: {
      finding:
        'laws "token-hash", "token-length", and "code-hash" each own only src/tokens.ts, a module of 23 non-blank lines',
      fixed:
        'law "tokens" owns src/tokens.ts, and its headline names how tokens and codes are hashed',
    },
  },
  "oracle/law-feature": {
    id: "oracle/law-feature",
    why: "With Starship.oracle({ features: true }), a person reviews oracles.lock one feature at a time. The ## Features section of the package's GLOSSARY.md, or of the workspace featuresFrom names, lists the features. Each law names one in law.feature and starts its id with it, as in `<feature>.<slug>`. One oracle file holds one feature, and every listed feature has a law, so a reader finds all laws of a feature and no feature is only a promise.",
    ways: [
      {
        safety: "safe",
        text: "Set law.feature to one of the slugs the finding lists, and write the law id as `<feature>.<slug>` with a lowercase kebab-case slug, such as `bio-verification.check-and-expire`.",
      },
      {
        safety: "safe",
        text: "Name the file `<feature>.oracle.test.ts` or `<feature>.<part>.oracle.test.ts`, and move each law of another feature into that feature's file.",
      },
      {
        safety: "care",
        text: "Add the missing feature to ## Features as `### <Feature Name>` with a one-sentence summary below it, and only with a law that uses it. Delete a feature no law needs.",
      },
      {
        safety: "person",
        text: "A new law id is a new entry in oracles.lock. Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.",
      },
    ],
    example: {
      finding:
        'law "check-and-expire" in packages/accounts/src/checks.oracle.test.ts has no law.feature',
      fixed:
        'packages/accounts/src/bio-verification.oracle.test.ts holds law "bio-verification.check-and-expire" with law.feature "bio-verification", and packages/accounts/GLOSSARY.md lists ### Bio verification',
    },
  },
} satisfies { readonly [id: string]: OracleRuleMeta };

export type OracleRuleId = keyof typeof ORACLE_RULE_META;

export const formatOracleMessage: {
  (meta: OracleRuleMeta): (detail: string) => string;
  (detail: string, meta: OracleRuleMeta): string;
} = Function.dual(
  2,
  (detail: string, meta: OracleRuleMeta): string =>
    `${detail} (run \`starship explain ${meta.id}\`)`,
);

export const oracleMessage: {
  (id: OracleRuleId): (detail: string) => string;
  (detail: string, id: OracleRuleId): string;
} = Function.dual(2, (detail: string, id: OracleRuleId): string =>
  formatOracleMessage(detail, ORACLE_RULE_META[id]),
);
