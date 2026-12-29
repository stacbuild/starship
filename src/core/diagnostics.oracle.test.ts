import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Result, Schema, String } from "effect";
import {
  CORE_RULE_IDS,
  formatCliFinding,
  formatOxlintMessage,
  formatRuleExplanation,
  lookupRuleMeta,
} from "./diagnostics.ts";
import type { CustomRule, FixWay, RuleExample, RuleMeta } from "./schema.ts";

const LAW = {
  statement: Array.join(
    [
      "Every built-in rule id returns metadata with that id.",
      "- The reason, each fix, and both sides of the example take one line.",
      "- Fixes run safe, care, then person.",
      "A custom rule id returns its own metadata, and an unknown id returns nothing.",
      "Each message prints its parts in a fixed order:",
      "- A lint message prints the detail, the first fix with its safety, and the explain command.",
      "- An explanation prints the id, the reason, the fixes in order, and any example.",
      "- A command-line finding prints the rule with its detail, any file, the explanation, and the explain command.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.3 (structured agent-steering diagnostics), approved for SV1.",
  limits:
    "Texts come from a small pool of single-line phrases; the built-in registry is judged by shape and order, not by its wording.",
} satisfies OracleLaw;

const rankOf = (safety: string): number =>
  safety === "safe" ? 0 : safety === "care" ? 1 : safety === "person" ? 2 : -1;

const ObservedMeta = Schema.Struct({
  id: Schema.String,
  why: Schema.String,
  ways: Schema.Array(Schema.Struct({ safety: Schema.String, text: Schema.String })),
  example: Schema.optionalKey(Schema.Struct({ finding: Schema.String, fixed: Schema.String })),
});

type ObservedMeta = typeof ObservedMeta.Type;

const ObservedRegistry = Schema.Array(
  Schema.Struct({ id: Schema.String, meta: Schema.UndefinedOr(ObservedMeta) }),
);

type ObservedRegistry = typeof ObservedRegistry.Type;

const CUSTOM_IDS = ["acme/one", "acme/two", "acme/three"] as const;

type Probe =
  | { readonly kind: "core"; readonly index: number }
  | { readonly kind: "custom"; readonly id: string }
  | { readonly kind: "unknown"; readonly id: string };

type MetaPlan = {
  readonly id: string;
  readonly why: string;
  readonly first: FixWay;
  readonly rest: ReadonlyArray<FixWay>;
  readonly example: RuleExample | null;
};

type RulePlan = MetaPlan & {
  readonly allowTests: boolean;
};

type DiagnosticsHistory = {
  readonly meta: MetaPlan;
  readonly detail: string;
  readonly file: string | null;
  readonly rules: ReadonlyArray<RulePlan>;
  readonly probe: Probe;
};

type RegistryShape = {
  readonly id: string;
  readonly resolved: boolean;
  readonly sameId: boolean;
  readonly why: boolean;
  readonly ways: boolean;
  readonly ordered: boolean;
  readonly example: boolean;
};

type Expected = {
  readonly oxlint: string;
  readonly explanation: string;
  readonly cli: string;
  readonly lookup: RuleMeta | undefined | "registry";
};

const text: fc.Arbitrary<string> = fc.constantFrom(
  "keep layers apart",
  "use the shared values",
  "ask the owner",
  "wire types belong to services",
  "a imports wire",
  "a imports model",
  "move it",
  "x",
);

const way: fc.Arbitrary<FixWay> = fc.record({
  safety: fc.constantFrom("safe", "care", "person"),
  text,
});

const metaFields = {
  why: text,
  first: way,
  rest: fc.array(way, { maxLength: 2 }),
  example: fc.option(fc.record({ finding: text, fixed: text }), { nil: null }),
};

const historyArbitrary: fc.Arbitrary<DiagnosticsHistory> = fc.record({
  meta: fc.record({ id: fc.constantFrom(...CUSTOM_IDS), ...metaFields }),
  detail: text,
  file: fc.option(fc.constantFrom("apps/web/package.json", "src/a.ts"), { nil: null }),
  rules: fc.uniqueArray(
    fc.record({ id: fc.constantFrom(...CUSTOM_IDS), ...metaFields, allowTests: fc.boolean() }),
    { maxLength: 3, selector: (rule) => rule.id },
  ),
  probe: fc.oneof(
    fc.record({ kind: fc.constant("core"), index: fc.nat({ max: CORE_RULE_IDS.length - 1 }) }),
    fc.record({ kind: fc.constant("custom"), id: fc.constantFrom(...CUSTOM_IDS) }),
    fc.record({ kind: fc.constant("unknown"), id: fc.constantFrom("acme/none", "starship/none") }),
  ),
});

const metaOf = (plan: MetaPlan): RuleMeta => {
  const base = { id: plan.id, why: plan.why, ways: [plan.first, ...plan.rest] } satisfies RuleMeta;
  return plan.example === null ? base : { ...base, example: plan.example };
};

const ruleOf = (plan: RulePlan): CustomRule => {
  const base = {
    id: plan.id,
    from: { kind: ["domain"] },
    deny: "@acme/wire",
    why: plan.why,
    ways: [plan.first, ...plan.rest],
    allowTests: plan.allowTests,
  } satisfies CustomRule;
  return plan.example === null ? base : { ...base, example: plan.example };
};

const bodyLines = (meta: RuleMeta): ReadonlyArray<string> => {
  const lines = [`  why: ${meta.why}`, "  fix:"];
  for (const fix of meta.ways) {
    lines.push(`    [${fix.safety}] ${fix.text}`);
  }
  if (meta.example !== undefined) {
    lines.push(
      "  example:",
      `    finding: ${meta.example.finding}`,
      `    fixed: ${meta.example.fixed}`,
    );
  }
  return lines;
};

const oneLine = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0 && !String.includes("\n")(value);

const shapeOf = (id: string, meta: ObservedMeta | undefined): RegistryShape => {
  const ways = meta?.ways ?? [];
  const ranks = Array.map(ways, (fix) => rankOf(fix.safety));
  return {
    id,
    resolved: meta !== undefined,
    sameId: meta?.id === id,
    why: oneLine(meta?.why),
    ways:
      ways.length > 0 &&
      Array.every(ways, (fix, index) => oneLine(fix.text) && (ranks[index] ?? -1) >= 0),
    ordered: Array.every(ranks, (rank, index) => index === 0 || (ranks[index - 1] ?? 3) <= rank),
    example: oneLine(meta?.example?.finding) && oneLine(meta?.example?.fixed),
  };
};

const registryOf = (value: unknown): ObservedRegistry => {
  const decoded = Schema.decodeUnknownResult(ObservedRegistry)(value);
  return Result.isSuccess(decoded) ? decoded.success : [];
};

const attempt = <A>(run: () => A): A | "threw" => {
  try {
    return run();
  } catch {
    return "threw";
  }
};

const observed = (
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
): Observation | undefined =>
  Option.getOrUndefined(
    Array.findFirst(observations, (observation) => observation.checkpoint === checkpoint),
  );

const STATE_EXAMPLE = "meta-with-example";
const STATE_NO_EXAMPLE = "meta-without-example";
const STATE_FILE = "finding-with-file";
const STATE_NO_FILE = "finding-without-file";
const STATE_CORE = "probe-core-rule";
const STATE_CUSTOM_HIT = "probe-declared-custom-rule";
const STATE_CUSTOM_MISS = "probe-undeclared-custom-rule";
const STATE_UNKNOWN = "probe-unknown-rule";

const SAFE: FixWay = { safety: "safe", text: "use the shared values" };
const PERSON: FixWay = { safety: "person", text: "ask the owner" };

const declaredMeta: MetaPlan = {
  id: "acme/two",
  why: "wire types belong to services",
  first: SAFE,
  rest: [PERSON],
  example: { finding: "a imports wire", fixed: "a imports model" },
};

const declaredRule: RulePlan = { ...declaredMeta, allowTests: true };

oracleProperty({
  id: "rule-diagnostics",
  owns: ["src/core/diagnostics.ts"],
  law: LAW,
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [1],
    states: [
      STATE_EXAMPLE,
      STATE_NO_EXAMPLE,
      STATE_FILE,
      STATE_NO_FILE,
      STATE_CORE,
      STATE_CUSTOM_HIT,
      STATE_CUSTOM_MISS,
      STATE_UNKNOWN,
    ],
    constructed: [
      {
        name: "a finding with a file and an example resolves a declared custom rule",
        enters: [STATE_EXAMPLE, STATE_FILE, STATE_CUSTOM_HIT],
        build: (generated: DiagnosticsHistory): DiagnosticsHistory => ({
          ...generated,
          meta: declaredMeta,
          file: "src/a.ts",
          rules: [declaredRule, { ...declaredRule, id: "acme/one", example: null }],
          probe: { kind: "custom", id: "acme/two" },
        }),
      },
      {
        name: "a finding without a file or example resolves a built-in rule",
        enters: [STATE_NO_EXAMPLE, STATE_NO_FILE, STATE_CORE],
        build: (generated: DiagnosticsHistory): DiagnosticsHistory => ({
          ...generated,
          meta: { ...declaredMeta, example: null },
          file: null,
          probe: { kind: "core", index: 0 },
        }),
      },
      {
        name: "an undeclared custom id resolves to nothing",
        enters: [STATE_CUSTOM_MISS],
        build: (generated: DiagnosticsHistory): DiagnosticsHistory => ({
          ...generated,
          rules: [{ ...declaredRule, id: "acme/one" }],
          probe: { kind: "custom", id: "acme/three" },
        }),
      },
      {
        name: "an unknown starship id resolves to nothing",
        enters: [STATE_UNKNOWN],
        build: (generated: DiagnosticsHistory): DiagnosticsHistory => ({
          ...generated,
          rules: [declaredRule],
          probe: { kind: "unknown", id: "starship/none" },
        }),
      },
    ],
  },
  model: (history): Expected => {
    const meta = metaOf(history.meta);
    const [head] = meta.ways;
    const probeId = history.probe.kind === "core" ? undefined : history.probe.id;
    const declared = Option.getOrUndefined(
      Array.findFirst(history.rules, (rule) => rule.id === probeId),
    );
    return {
      oxlint: `${history.detail} [${head.safety}] ${head.text} (run \`starship explain ${meta.id}\`)`,
      explanation: Array.join([meta.id, ...bodyLines(meta)], "\n"),
      cli: Array.join(
        [
          `${meta.id}: ${history.detail}`,
          ...(history.file === null ? [] : [`  file: ${history.file}`]),
          ...bodyLines(meta),
          `  explain: starship explain ${meta.id}`,
        ],
        "\n",
      ),
      lookup:
        history.probe.kind === "core"
          ? "registry"
          : history.probe.kind === "custom" && declared !== undefined
            ? metaOf(declared)
            : undefined,
    };
  },
  driver: (history, observe) => {
    const meta = metaOf(history.meta);
    const rules = Array.map(history.rules, ruleOf);
    const probe =
      history.probe.kind === "core" ? (CORE_RULE_IDS[history.probe.index] ?? "") : history.probe.id;
    observe(
      "oxlint",
      attempt(() => formatOxlintMessage(history.detail, meta)),
    );
    observe(
      "explanation",
      attempt(() => formatRuleExplanation(meta)),
    );
    observe(
      "cli",
      attempt(() =>
        formatCliFinding(
          history.file === null
            ? { rule: meta.id, detail: history.detail, meta }
            : { rule: meta.id, detail: history.detail, file: history.file, meta },
        ),
      ),
    );
    observe(
      "lookup",
      attempt(() => {
        const found = lookupRuleMeta(probe, rules);
        return typeof found === "function" ? "function" : found;
      }),
    );
    observe(
      "registry",
      attempt(() =>
        Array.map(CORE_RULE_IDS, (id) => {
          const found = lookupRuleMeta(id);
          return { id, meta: typeof found === "function" ? "function" : found };
        }),
      ),
    );
  },
  check: (history, observations, expected) => {
    const entries = registryOf(observed(observations, "registry")?.value);
    const probeIndex = history.probe.kind === "core" ? history.probe.index : -1;
    return (
      differs(
        "oxlint",
        "oxlint message",
        observed(observations, "oxlint")?.value,
        expected.oxlint,
      ) ??
      differs(
        "explanation",
        "explanation",
        observed(observations, "explanation")?.value,
        expected.explanation,
      ) ??
      differs("cli", "cli finding", observed(observations, "cli")?.value, expected.cli) ??
      differs(
        "registry",
        "registry ids",
        Array.map(entries, (entry) => entry.id),
        Array.filter([...new Set(CORE_RULE_IDS)], (id) => String.startsWith("starship/")(id)),
      ) ??
      differs(
        "registry",
        "registry shape",
        Array.map(entries, (entry) => shapeOf(entry.id, entry.meta)),
        Array.map(CORE_RULE_IDS, (id): RegistryShape => ({
          id,
          resolved: true,
          sameId: true,
          why: true,
          ways: true,
          ordered: true,
          example: true,
        })),
      ) ??
      differs(
        "lookup",
        "lookup",
        observed(observations, "lookup")?.value,
        expected.lookup === "registry" ? entries[probeIndex]?.meta : expected.lookup,
      ) ??
      pass
    );
  },
  reached: (history) => {
    const hit: Array<string> = [
      history.meta.example === null ? STATE_NO_EXAMPLE : STATE_EXAMPLE,
      history.file === null ? STATE_NO_FILE : STATE_FILE,
    ];
    if (history.probe.kind === "core") {
      hit.push(STATE_CORE);
    } else if (history.probe.kind === "unknown") {
      hit.push(STATE_UNKNOWN);
    } else {
      const probe = history.probe;
      hit.push(
        Array.some(history.rules, (rule) => rule.id === probe.id)
          ? STATE_CUSTOM_HIT
          : STATE_CUSTOM_MISS,
      );
    }
    return hit;
  },
  calibrations: [
    {
      name: "an Oxlint message without the explain hint fails",
      law: "oxlint message",
      history: {
        constructed: "a finding with a file and an example resolves a declared custom rule",
      },
      corrupt: (observations, history) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "oxlint"
            ? { ...observation, value: `${history.detail} [safe] ${SAFE.text}` }
            : observation,
        ),
    },
    {
      name: "a built-in rule without an example fails",
      law: "registry shape",
      history: { constructed: "a finding without a file or example resolves a built-in rule" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "registry"
            ? {
                ...observation,
                value: Array.map(CORE_RULE_IDS, (id) => ({
                  id,
                  meta: { id, why: "keep layers apart", ways: [SAFE] },
                })),
              }
            : observation,
        ),
    },
  ],
});
