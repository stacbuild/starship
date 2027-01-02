import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Predicate, Record, Result, Schema, String } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { CoreRuleId } from "./diagnostics.ts";
import type { RelaxableFlag } from "./packs.ts";
import type { StarshipKind } from "./schema.ts";
import {
  EFFECT_HYBRID_RULES,
  EFFECT_STRICT_RULES,
  evaluateTsconfigs,
  HYBRID_EFFECT_KINDS,
} from "./tsconfig.ts";
import type { ResolvedTsconfig, TsconfigValue, TsconfigWorkspace } from "./tsconfig.ts";

const LAW = {
  statement: Array.join(
    [
      "A workspace with a TypeScript file and no tsconfig gets a missing finding.",
      "An unreadable extends chain gets an unresolved finding.",
      "Each floor flag must resolve to true unless relaxed, and no strict sub-flag may resolve to false.",
      "With the Effect pack, every tsconfig needs the Effect plugin with diagnostics active and suggestions failing tsc.",
      "Every required rule for the workspace kind must be error, with no override disabling flags or weakening rules.",
      "Two exceptions cover an override whose every glob names one file kind:",
      "- Test and testkit files may lower the layer-provision rule and the async-function rule.",
      "- Page scripts may lower the fifteen rules that native browser code breaks.",
      "Each finding names the file and origin.",
    ],
    "\n",
  ),
  authority:
    "Starship M2 blueprint, section 1.5 (tsconfig presets and floor: floor flags, strict sub-flags, relax, and the hardened Effect plugin check), rule table for starship/tsconfig-missing, tsconfig-unresolved, tsconfig-floor, and tsconfig-effect-plugin.",
  limits:
    "Up to three workspaces with up to two resolved tsconfigs each; option values are true, false, the string true, or unset; plugins come from a fixed pool of valid strict/hybrid configs, bypass flags, weakened severities, malformed/weakening overrides, and non-lists, or are a strict config with one override that sets up to three of twenty rules, or all fifteen page-script rules, for up to three globs from a fixed pool of test, testkit, page-script, and wider globs, or for a missing or malformed include; origins are known for every set option or for none. The law judges resolved options as given, not how the resolver merges an extends chain.",
} satisfies OracleLaw;

const FLOOR: ReadonlyArray<string> = [
  "strict",
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "verbatimModuleSyntax",
  "isolatedModules",
  "noImplicitOverride",
  "noFallthroughCasesInSwitch",
];

const RELAXABLE: ReadonlyArray<RelaxableFlag> = [
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "verbatimModuleSyntax",
  "isolatedModules",
  "noImplicitOverride",
  "noFallthroughCasesInSwitch",
];

const SUB_FLAGS: ReadonlyArray<string> = [
  "noImplicitAny",
  "noImplicitThis",
  "strictNullChecks",
  "strictFunctionTypes",
  "strictBindCallApply",
  "strictPropertyInitialization",
  "strictBuiltinIteratorReturn",
  "alwaysStrict",
  "useUnknownInCatchVariables",
];

const errorMap = (rules: ReadonlyArray<string>): Readonly<Record<string, Schema.Json>> =>
  Record.fromEntries(Array.map(rules, (rule): [string, Schema.Json] => [rule, "error"]));

const STRICT_SEVERITY = errorMap(EFFECT_STRICT_RULES);
const HYBRID_SEVERITY = errorMap(EFFECT_HYBRID_RULES);

const STRICT_PLUGIN = {
  name: "@effect/language-service",
  diagnostics: true,
  includeSuggestionsInTsc: true,
  ignoreEffectErrorsInTscExitCode: false,
  ignoreEffectWarningsInTscExitCode: false,
  ignoreEffectSuggestionsInTscExitCode: false,
  diagnosticSeverity: STRICT_SEVERITY,
};

const HYBRID_PLUGIN = {
  ...STRICT_PLUGIN,
  diagnosticSeverity: HYBRID_SEVERITY,
};

type PluginPlan =
  | "unset"
  | "empty"
  | "strict"
  | "hybrid"
  | "mixed"
  | "lenient"
  | "unflagged"
  | "diagOff"
  | "noSuggestions"
  | "ignoreErrors"
  | "ignoreWarnings"
  | "nullSeverity"
  | "arraySeverity"
  | "missingOne"
  | "missingFive"
  | "overrideValid"
  | "overrideFlagOnly"
  | "overrideNoOpts"
  | "overrideBadList"
  | "overrideBadEntry"
  | "overrideBadOpts"
  | "overrideBadFlag"
  | "overrideBadSev"
  | "overrideWeaken"
  | "overrideUnrelated"
  | "impostor"
  | "scalar";

const PLUGINS: Readonly<Record<PluginPlan, TsconfigValue | undefined>> = {
  unset: undefined,
  empty: [],
  strict: [STRICT_PLUGIN],
  hybrid: [HYBRID_PLUGIN],
  mixed: [
    { name: "other" },
    {
      name: "@effect/language-service",
      ignoreEffectSuggestionsInTscExitCode: false,
      diagnosticSeverity: STRICT_SEVERITY,
    },
  ],
  lenient: [{ ...STRICT_PLUGIN, ignoreEffectSuggestionsInTscExitCode: true }],
  unflagged: [
    {
      name: "@effect/language-service",
      diagnosticSeverity: STRICT_SEVERITY,
    },
  ],
  diagOff: [{ ...STRICT_PLUGIN, diagnostics: false }],
  noSuggestions: [{ ...STRICT_PLUGIN, includeSuggestionsInTsc: false }],
  ignoreErrors: [{ ...STRICT_PLUGIN, ignoreEffectErrorsInTscExitCode: true }],
  ignoreWarnings: [{ ...STRICT_PLUGIN, ignoreEffectWarningsInTscExitCode: true }],
  nullSeverity: [{ ...STRICT_PLUGIN, diagnosticSeverity: null }],
  arraySeverity: [{ ...STRICT_PLUGIN, diagnosticSeverity: [] }],
  missingOne: [
    {
      ...STRICT_PLUGIN,
      diagnosticSeverity: { ...STRICT_SEVERITY, floatingEffect: "warning" },
    },
  ],
  missingFive: [
    {
      ...STRICT_PLUGIN,
      diagnosticSeverity: {
        ...STRICT_SEVERITY,
        asyncFunction: "off",
        cryptoRandomUUID: "off",
        globalConsole: "off",
        globalDate: "off",
        globalFetch: "off",
      },
    },
  ],
  overrideValid: [
    {
      ...STRICT_PLUGIN,
      overrides: [
        {
          include: ["src/**"],
          options: {
            diagnostics: true,
            ignoreEffectSuggestionsInTscExitCode: false,
            diagnosticSeverity: { floatingEffect: "error" },
          },
        },
      ],
    },
  ],
  overrideFlagOnly: [
    {
      ...STRICT_PLUGIN,
      overrides: [{ include: ["src/**"], options: { diagnostics: true } }],
    },
  ],
  overrideNoOpts: [{ ...STRICT_PLUGIN, overrides: [{ include: ["src/**"] }] }],
  overrideBadList: [{ ...STRICT_PLUGIN, overrides: "bad" }],
  overrideBadEntry: [{ ...STRICT_PLUGIN, overrides: ["bad"] }],
  overrideBadOpts: [{ ...STRICT_PLUGIN, overrides: [{ options: "bad" }] }],
  overrideBadFlag: [
    {
      ...STRICT_PLUGIN,
      overrides: [{ include: ["src/**"], options: { ignoreEffectSuggestionsInTscExitCode: true } }],
    },
  ],
  overrideBadSev: [
    {
      ...STRICT_PLUGIN,
      overrides: [{ include: ["src/**"], options: { diagnosticSeverity: null } }],
    },
  ],
  overrideWeaken: [
    {
      ...STRICT_PLUGIN,
      overrides: [
        { include: ["src/**"], options: { diagnosticSeverity: { floatingEffect: "off" } } },
      ],
    },
  ],
  overrideUnrelated: [
    {
      ...HYBRID_PLUGIN,
      overrides: [
        { include: ["src/**"], options: { diagnosticSeverity: { asyncFunction: "off" } } },
      ],
    },
  ],
  impostor: [{ name: "other", ignoreEffectSuggestionsInTscExitCode: false }],
  scalar: "@effect/language-service",
};

type ScopedOverride = {
  readonly include: TsconfigValue | undefined;
  readonly rules: ReadonlyArray<string>;
  readonly level: "error" | "warning" | "off";
  readonly diagnostics: boolean;
};

type Plugins = PluginPlan | ScopedOverride;

const TEST_RULES: ReadonlyArray<string> = ["asyncFunction", "strictEffectProvide"];

const PAGE_SCRIPT_RULES: ReadonlyArray<string> = [
  "preferEffectString",
  "preferEffectArray",
  "preferEffectRecord",
  "forLoopPushToForEach",
  "globalFetch",
  "globalTimers",
  "globalDate",
  "globalRandom",
  "globalConsole",
  "globalJson",
  "cryptoRandomUUID",
  "newPromise",
  "asyncFunction",
  "abortControllerInEffect",
  "strictEffectProvide",
];

const FIXED_RULES: ReadonlyArray<string> = [
  "nodeBuiltinImport",
  "processEnv",
  "strictBooleanExpressions",
  "extendsNativeError",
  "floatingEffect",
];

const TEST_GLOBS: ReadonlyArray<string> = [
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.test.mts",
  "**/*.test.cts",
  "**/*.testkit.ts",
  "**/*.testkit.tsx",
  "**/*.testkit.mts",
  "**/*.testkit.cts",
  "../../src/**/*.oracle.test.ts",
  "src/orders.test.ts",
];

const PAGE_SCRIPT_GLOBS: ReadonlyArray<string> = [
  "**/*.page-script.ts",
  "**/*.page-script.mts",
  "**/*.page-script.cts",
  "src/http/cart.page-script.ts",
];

const PAGE_SCRIPT_LOOKALIKES: ReadonlyArray<string> = [
  "**/*.page-script.tsx",
  "**/*.page-script.js",
  "**/*.page-script.*",
  "**/*.page-script.ts/**",
  "**/*page-script.ts",
  "**/*.page-script-ts",
];

const WIDER_GLOBS: ReadonlyArray<string> = [
  "**/*.ts",
  "src/**",
  "../tools/env/**/*.ts",
  "**/*.test.*",
  "**/*.test.ts*",
  "**/*.testkit.*s",
  "**/*.test.ts/**",
  "**/*.tests.ts",
  "**/*test.ts",
  "**/test.ts",
  "**/*.test-ts",
  "**/*.test.js",
];

const MALFORMED_INCLUDES: ReadonlyArray<TsconfigValue> = [
  "**/*.test.ts",
  null,
  [null],
  ["**/*.test.ts", 1],
];

type OverrideScope = "test" | "page-script" | "wider";

const scopeOf = (include: TsconfigValue | undefined): OverrideScope => {
  const names = (globs: ReadonlyArray<string>): boolean =>
    Array.isArray(include) &&
    include.length > 0 &&
    Array.every(include, (glob) => Array.some(globs, (known) => known === glob));
  return names(TEST_GLOBS) ? "test" : names(PAGE_SCRIPT_GLOBS) ? "page-script" : "wider";
};

const RELAXED_IN: Readonly<Record<OverrideScope, ReadonlyArray<string>>> = {
  test: TEST_RULES,
  "page-script": PAGE_SCRIPT_RULES,
  wider: [],
};

const scopedEntry = ({ include, rules, level, diagnostics }: ScopedOverride): Schema.Json => {
  const options = {
    diagnostics,
    diagnosticSeverity: Record.fromEntries(
      Array.map(rules, (rule): [string, Schema.Json] => [rule, level]),
    ),
  };
  return include === undefined ? { options } : { include, options };
};

const pluginsOf = (plan: Plugins): TsconfigValue | undefined =>
  Predicate.isString(plan) ? PLUGINS[plan] : [{ ...STRICT_PLUGIN, overrides: [scopedEntry(plan)] }];

type Value = "true" | "false" | "text" | "unset";

type TsconfigPlan =
  | { readonly error: string }
  | {
      readonly floor: ReadonlyArray<Value>;
      readonly subs: ReadonlyArray<Value>;
      readonly plugins: Plugins;
      readonly origin: string | null;
    };

type WorkspacePlan = {
  readonly dir: string;
  readonly kind: StarshipKind | undefined;
  readonly hasTypeScript: boolean;
  readonly hasTsconfig: boolean;
  readonly tsconfigs: ReadonlyArray<TsconfigPlan>;
};

type TsconfigHistory = {
  readonly workspaces: ReadonlyArray<WorkspacePlan>;
  readonly relax: ReadonlyArray<RelaxableFlag>;
  readonly effect: boolean;
};

type Owed = {
  readonly rule: CoreRuleId;
  readonly file: string;
  readonly mentions: ReadonlyArray<string>;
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

const valueOf = (value: Value): TsconfigValue | undefined =>
  value === "true" ? true : value === "false" ? false : value === "text" ? "true" : undefined;

const nameOf = (index: number): string => `@acme/w${index}`;

const fileOf = (dir: string, index: number): string =>
  Array.join(
    [
      ...Array.filter(String.split(dir, "/"), (segment) => segment !== "" && segment !== "."),
      index === 0 ? "tsconfig.json" : `tsconfig.${index}.json`,
    ],
    "/",
  );

const resolvedOf = (plan: TsconfigPlan, file: string): ResolvedTsconfig => {
  if ("error" in plan) {
    return { file, error: plan.error };
  }
  const entries: ReadonlyArray<readonly [string, TsconfigValue | undefined]> = [
    ...Array.map(FLOOR, (flag, index): readonly [string, TsconfigValue | undefined] => [
      flag,
      valueOf(plan.floor[index] ?? "unset"),
    ]),
    ...Array.map(SUB_FLAGS, (flag, index): readonly [string, TsconfigValue | undefined] => [
      flag,
      valueOf(plan.subs[index] ?? "unset"),
    ]),
    ["plugins", pluginsOf(plan.plugins)],
  ];
  const set = Array.flatMap(
    entries,
    ([key, value]): ReadonlyArray<readonly [string, TsconfigValue]> =>
      value === undefined ? [] : [[key, value]],
  );
  const origin = plan.origin;
  return {
    file,
    options: Record.fromEntries(set),
    origins:
      origin === null
        ? {}
        : Record.fromEntries(Array.map(set, ([key]): [string, string] => [key, origin])),
  };
};

const workspacesOf = (history: TsconfigHistory): ReadonlyArray<TsconfigWorkspace> =>
  Array.map(history.workspaces, (plan, index): TsconfigWorkspace => {
    const base = {
      workspace: nameOf(index),
      dir: plan.dir,
      hasTypeScript: plan.hasTypeScript,
      hasTsconfig: plan.hasTsconfig,
      tsconfigs: Array.map(plan.tsconfigs, (tsconfig, position) =>
        resolvedOf(tsconfig, fileOf(plan.dir, position)),
      ),
    };
    return plan.kind === undefined ? base : { ...base, kind: plan.kind };
  });

const shown = (value: Value): string =>
  value === "true" ? "true" : value === "false" ? "false" : value === "text" ? '"true"' : "unset";

const settingMentions = (
  key: string,
  value: Value,
  origin: string | null,
): ReadonlyArray<string> =>
  value === "unset"
    ? [`${key} is unset`]
    : [`${key} resolves to ${shown(value)}`, ...(origin === null ? [] : [`set in ${origin}`])];

const isHybridKind = (kind: StarshipKind | undefined): boolean =>
  kind !== undefined && Array.contains(HYBRID_EFFECT_KINDS, kind);

const loweredRules = (
  { rules, level, diagnostics }: ScopedOverride,
  kind: StarshipKind | undefined,
): ReadonlyArray<string> =>
  diagnostics && level !== "error"
    ? Array.filter(
        rules,
        (rule) => !isHybridKind(kind) || Array.contains(EFFECT_HYBRID_RULES, rule),
      )
    : [];

const scopedFailureMention = (
  plan: ScopedOverride,
  kind: StarshipKind | undefined,
): string | undefined => {
  if (!plan.diagnostics) {
    return "overrides violates diagnostics must not be disabled";
  }
  const relaxed = RELAXED_IN[scopeOf(plan.include)];
  const [weakened] = Array.filter(
    loweredRules(plan, kind),
    (rule) => !Array.contains(relaxed, rule),
  );
  return weakened === undefined ? undefined : `overrides weakens required rule ${weakened}`;
};

const effectFailureMention = (
  plan: Plugins,
  kind: StarshipKind | undefined,
): string | undefined => {
  if (!Predicate.isString(plan)) {
    return scopedFailureMention(plan, kind);
  }
  switch (plan) {
    case "strict":
    case "mixed":
    case "overrideValid":
    case "overrideFlagOnly":
    case "overrideNoOpts":
      return undefined;
    case "hybrid":
    case "overrideUnrelated":
      return isHybridKind(kind)
        ? undefined
        : "missing or non-error required rule(s) (10): asyncFunction, cryptoRandomUUID, globalConsole, globalDate, globalFetch (+5 more)";
    case "unset":
    case "empty":
    case "impostor":
    case "scalar":
      return "no @effect/language-service plugin is configured";
    case "lenient":
    case "unflagged":
      return "ignoreEffectSuggestionsInTscExitCode must be false";
    case "diagOff":
      return "diagnostics must not be disabled";
    case "noSuggestions":
      return "includeSuggestionsInTsc must not be disabled";
    case "ignoreErrors":
      return "ignoreEffectErrorsInTscExitCode must be false";
    case "ignoreWarnings":
      return "ignoreEffectWarningsInTscExitCode must be false";
    case "nullSeverity":
    case "arraySeverity":
      return "diagnosticSeverity must set all required rules to error";
    case "missingOne":
      return "missing or non-error required rule(s) (1): floatingEffect";
    case "missingFive":
      return isHybridKind(kind)
        ? undefined
        : "missing or non-error required rule(s) (5): asyncFunction, cryptoRandomUUID, globalConsole, globalDate, globalFetch";
    case "overrideBadList":
      return "overrides must be an array";
    case "overrideBadEntry":
      return "overrides entry must be an object";
    case "overrideBadOpts":
      return "overrides options must be an object";
    case "overrideBadFlag":
      return "overrides violates ignoreEffectSuggestionsInTscExitCode must be false";
    case "overrideBadSev":
      return "overrides diagnosticSeverity must be an object";
    case "overrideWeaken":
      return "overrides weakens required rule floatingEffect";
  }
};

const effectSatisfied = (plan: Plugins, kind: StarshipKind | undefined): boolean =>
  effectFailureMention(plan, kind) === undefined;

const missingOwed = (workspace: WorkspacePlan, index: number): Owed => ({
  rule: "starship/tsconfig-missing",
  file: fileOf(workspace.dir, 0),
  mentions: [nameOf(index), "tsconfig.json"],
});

const owedFor = (history: TsconfigHistory): ReadonlyArray<Owed> =>
  Array.flatMap(history.workspaces, (workspace, index) => [
    ...(workspace.hasTypeScript && !workspace.hasTsconfig ? [missingOwed(workspace, index)] : []),
    ...Array.flatMap(workspace.tsconfigs, (plan, position): ReadonlyArray<Owed> => {
      const file = fileOf(workspace.dir, position);
      if ("error" in plan) {
        return [{ rule: "starship/tsconfig-unresolved", file, mentions: [file, plan.error] }];
      }
      const floor = Array.flatMap(FLOOR, (flag, flagIndex): ReadonlyArray<Owed> => {
        const value = plan.floor[flagIndex] ?? "unset";
        const relaxed = Array.some(history.relax, (relaxedFlag) => relaxedFlag === flag);
        return value === "true" || relaxed
          ? []
          : [
              {
                rule: "starship/tsconfig-floor",
                file,
                mentions: [file, ...settingMentions(flag, value, plan.origin)],
              },
            ];
      });
      const subs = Array.flatMap(SUB_FLAGS, (flag, flagIndex): ReadonlyArray<Owed> => {
        const value = plan.subs[flagIndex] ?? "unset";
        return value === "false"
          ? [
              {
                rule: "starship/tsconfig-floor",
                file,
                mentions: [file, ...settingMentions(flag, value, plan.origin)],
              },
            ]
          : [];
      });
      const pluginsSet = plan.plugins !== "unset";
      const reason = effectFailureMention(plan.plugins, workspace.kind);
      const effect: ReadonlyArray<Owed> =
        history.effect && reason !== undefined
          ? [
              {
                rule: "starship/tsconfig-effect-plugin",
                file,
                mentions: [
                  file,
                  "@effect/language-service",
                  pluginsSet ? "plugins" : "plugins is unset",
                  ...(pluginsSet && plan.origin !== null ? [`set in ${plan.origin}`] : []),
                  reason,
                ],
              },
            ]
          : [];
      return [...floor, ...subs, ...effect];
    }),
  ]);

const ObservedFindings = Schema.Array(
  Schema.Struct({
    rule: Schema.String,
    file: Schema.optionalKey(Schema.String),
    detail: Schema.String,
    meta: Schema.Unknown,
  }),
);

type Summary = {
  readonly rule: string;
  readonly file: string | undefined;
  readonly meta: unknown;
  readonly missing: ReadonlyArray<string>;
  readonly clean: boolean;
};

const summarized = (
  value: unknown,
  owed: ReadonlyArray<Owed>,
): ReadonlyArray<Summary> | "malformed" => {
  const decoded = Schema.decodeUnknownResult(ObservedFindings)(value);
  return Result.isFailure(decoded)
    ? "malformed"
    : Array.map(decoded.success, (found, index) => ({
        rule: found.rule,
        file: found.file,
        meta: found.meta,
        missing: Array.filter(
          owed[index]?.mentions ?? [],
          (mention) => !String.includes(mention)(found.detail),
        ),
        clean:
          !String.includes("undefined")(found.detail) &&
          !String.includes("\n")(found.detail) &&
          !String.includes("(+0 more)")(found.detail),
      }));
};

const expectedSummary = (owed: ReadonlyArray<Owed>): ReadonlyArray<Summary> =>
  Array.map(owed, (finding) => ({
    rule: finding.rule,
    file: finding.file,
    meta: CORE_RULE_META[finding.rule],
    missing: [],
    clean: true,
  }));

const STATE_MISSING = "workspace-with-typescript-lacks-tsconfig";
const STATE_NO_TYPESCRIPT = "workspace-without-typescript-needs-none";
const STATE_UNRESOLVED = "unresolved-extends-chain";
const STATE_FALSE = "floor-flag-false";
const STATE_UNSET = "floor-flag-unset";
const STATE_TEXT = "floor-flag-not-boolean";
const STATE_RELAXED = "floor-flag-relaxed";
const STATE_SUB_FALSE = "strict-sub-flag-false";
const STATE_SUB_UNSET = "strict-sub-flag-unset-accepted";
const STATE_EFFECT_MISSING = "effect-plugin-missing";
const STATE_EFFECT_PRESENT = "effect-plugin-present";
const STATE_EFFECT_HYBRID_PASS = "effect-hybrid-accepted-for-ui-tooling";
const STATE_EFFECT_HYBRID_FAIL = "effect-hybrid-rejected-for-strict-kind";
const STATE_TEST_RELAXED = "test-only-override-relaxes-a-required-rule";
const STATE_TEST_OTHER_RULE = "test-only-override-weakens-another-rule";
const STATE_PAGE_RELAXED = "page-script-only-override-relaxes-a-required-rule";
const STATE_PAGE_OTHER_RULE = "page-script-only-override-weakens-another-rule";
const STATE_WIDER_SCOPE = "wider-override-weakens-a-relaxable-rule";
const STATE_ORIGIN_UNKNOWN = "origin-unknown";
const STATE_CLEAN = "tsconfig-meets-the-floor";

const scopedStates = (plan: Plugins, kind: StarshipKind | undefined): ReadonlyArray<string> => {
  if (Predicate.isString(plan)) {
    return [];
  }
  const scope = scopeOf(plan.include);
  return Array.map(loweredRules(plan, kind), (rule) => {
    const relaxed = Array.contains(RELAXED_IN[scope], rule);
    switch (scope) {
      case "test":
        return relaxed ? STATE_TEST_RELAXED : STATE_TEST_OTHER_RULE;
      case "page-script":
        return relaxed ? STATE_PAGE_RELAXED : STATE_PAGE_OTHER_RULE;
      case "wider":
        return Array.contains(PAGE_SCRIPT_RULES, rule) ? STATE_WIDER_SCOPE : "";
    }
  });
};

const historyStates = (history: TsconfigHistory): ReadonlyArray<string> =>
  Array.filter(
    Array.flatMap(history.workspaces, (workspace) => [
      workspace.hasTypeScript && !workspace.hasTsconfig ? STATE_MISSING : "",
      !workspace.hasTypeScript && !workspace.hasTsconfig ? STATE_NO_TYPESCRIPT : "",
      ...Array.flatMap(workspace.tsconfigs, (plan) => {
        if ("error" in plan) {
          return [STATE_UNRESOLVED];
        }
        const relaxed = (flag: string): boolean =>
          Array.some(history.relax, (item) => item === flag);
        const open = Array.map(FLOOR, (flag, index) => ({
          flag,
          value: plan.floor[index] ?? "unset",
        }));
        const effectOk = !history.effect || effectSatisfied(plan.plugins, workspace.kind);
        const clean =
          Array.every(open, ({ flag, value }) => value === "true" || relaxed(flag)) &&
          !Array.contains(plan.subs, "false") &&
          effectOk;
        return [
          Array.some(open, ({ flag, value }) => value === "false" && !relaxed(flag))
            ? STATE_FALSE
            : "",
          Array.some(open, ({ flag, value }) => value === "unset" && !relaxed(flag))
            ? STATE_UNSET
            : "",
          Array.some(open, ({ flag, value }) => value === "text" && !relaxed(flag))
            ? STATE_TEXT
            : "",
          Array.some(open, ({ flag, value }) => value !== "true" && relaxed(flag))
            ? STATE_RELAXED
            : "",
          Array.contains(plan.subs, "false") ? STATE_SUB_FALSE : "",
          Array.contains(plan.subs, "unset") ? STATE_SUB_UNSET : "",
          history.effect && !effectSatisfied(plan.plugins, workspace.kind)
            ? STATE_EFFECT_MISSING
            : "",
          history.effect && effectSatisfied(plan.plugins, workspace.kind)
            ? STATE_EFFECT_PRESENT
            : "",
          history.effect && plan.plugins === "hybrid" && isHybridKind(workspace.kind)
            ? STATE_EFFECT_HYBRID_PASS
            : "",
          history.effect && plan.plugins === "hybrid" && !isHybridKind(workspace.kind)
            ? STATE_EFFECT_HYBRID_FAIL
            : "",
          ...(history.effect ? scopedStates(plan.plugins, workspace.kind) : []),
          plan.origin === null && !clean ? STATE_ORIGIN_UNKNOWN : "",
          clean ? STATE_CLEAN : "",
        ];
      }),
    ]),
    (state) => state !== "",
  );

const valueArbitrary: fc.Arbitrary<Value> = fc.oneof(
  { weight: 6, arbitrary: fc.constant("true") },
  { weight: 1, arbitrary: fc.constantFrom("false", "text", "unset") },
);

const subArbitrary: fc.Arbitrary<Value> = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("true", "unset") },
  { weight: 1, arbitrary: fc.constant("false") },
);

const PLUGIN_PLANS: ReadonlyArray<PluginPlan> = [
  "unset",
  "empty",
  "strict",
  "hybrid",
  "mixed",
  "lenient",
  "unflagged",
  "diagOff",
  "noSuggestions",
  "ignoreErrors",
  "ignoreWarnings",
  "nullSeverity",
  "arraySeverity",
  "missingOne",
  "missingFive",
  "overrideValid",
  "overrideFlagOnly",
  "overrideNoOpts",
  "overrideBadList",
  "overrideBadEntry",
  "overrideBadOpts",
  "overrideBadFlag",
  "overrideBadSev",
  "overrideWeaken",
  "overrideUnrelated",
  "impostor",
  "scalar",
];

const KINDS: ReadonlyArray<StarshipKind | undefined> = [
  undefined,
  "service",
  "ui",
  "domain",
  "vendor",
  "platform",
  "shared",
  "tooling",
];

const includeArbitrary: fc.Arbitrary<TsconfigValue | undefined> = fc.oneof(
  { weight: 4, arbitrary: fc.array(fc.constantFrom(...TEST_GLOBS), { maxLength: 3 }) },
  {
    weight: 4,
    arbitrary: fc.array(fc.constantFrom(...PAGE_SCRIPT_GLOBS), { minLength: 1, maxLength: 3 }),
  },
  {
    weight: 3,
    arbitrary: fc.array(
      fc.constantFrom(
        ...TEST_GLOBS,
        ...PAGE_SCRIPT_GLOBS,
        ...PAGE_SCRIPT_LOOKALIKES,
        ...WIDER_GLOBS,
      ),
      { minLength: 1, maxLength: 3 },
    ),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom<TsconfigValue | undefined>(undefined, ...MALFORMED_INCLUDES),
  },
);

const rulesArbitrary: fc.Arbitrary<ReadonlyArray<string>> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.uniqueArray(
      fc.oneof(
        fc.constantFrom(...TEST_RULES),
        fc.constantFrom(...PAGE_SCRIPT_RULES),
        fc.constantFrom(...FIXED_RULES),
      ),
      { minLength: 1, maxLength: 3 },
    ),
  },
  { weight: 1, arbitrary: fc.constant(PAGE_SCRIPT_RULES) },
);

const pluginsArbitrary: fc.Arbitrary<Plugins> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(...PLUGIN_PLANS) },
  {
    weight: 2,
    arbitrary: fc.record({
      include: includeArbitrary,
      rules: rulesArbitrary,
      level: fc.constantFrom("off", "warning", "error"),
      diagnostics: fc.oneof(
        { weight: 6, arbitrary: fc.constant(true) },
        { weight: 1, arbitrary: fc.constant(false) },
      ),
    }),
  },
);

const tsconfigArbitrary: fc.Arbitrary<TsconfigPlan> = fc.oneof(
  { weight: 1, arbitrary: fc.record({ error: fc.constantFrom("extends cycle", "no such file") }) },
  {
    weight: 5,
    arbitrary: fc.record({
      floor: fc.array(valueArbitrary, { minLength: FLOOR.length, maxLength: FLOOR.length }),
      subs: fc.array(subArbitrary, { minLength: SUB_FLAGS.length, maxLength: SUB_FLAGS.length }),
      plugins: pluginsArbitrary,
      origin: fc.option(fc.constantFrom("tooling/base.json", "tsconfig.json"), { nil: null }),
    }),
  },
);

const workspaceArbitrary: fc.Arbitrary<WorkspacePlan> = fc.record({
  dir: fc.constantFrom(".", "pkgs/a", "./pkgs/b/"),
  kind: fc.constantFrom(...KINDS),
  hasTypeScript: fc.boolean(),
  hasTsconfig: fc.boolean(),
  tsconfigs: fc.array(tsconfigArbitrary, { maxLength: 2 }),
});

const scopedOverride = (
  include: TsconfigValue | undefined,
  rule: string,
  rest: Partial<Omit<ScopedOverride, "include">> = {},
): ScopedOverride => ({ include, rules: [rule], level: "off", diagnostics: true, ...rest });

const scopedWorkspace = (
  dir: string,
  kind: StarshipKind,
  overrides: ReadonlyArray<ScopedOverride>,
): WorkspacePlan => ({
  dir,
  kind,
  hasTypeScript: true,
  hasTsconfig: true,
  tsconfigs: Array.map(overrides, (plugins) => ({
    floor: ALL_TRUE,
    subs: SUBS_TRUE,
    plugins,
    origin: null,
  })),
});

const scopedHistory = (
  kind: StarshipKind,
  overrides: ReadonlyArray<ScopedOverride>,
): TsconfigHistory => ({
  workspaces: Array.map(Array.chunksOf(overrides, 2), (pair, index) =>
    scopedWorkspace(index === 0 ? "." : "pkgs/a", kind, pair),
  ),
  relax: [],
  effect: true,
});

const widerScopes = (first: string, globs: ReadonlyArray<string>): TsconfigHistory =>
  scopedHistory(
    "service",
    Array.map(globs, (glob) => scopedOverride([first, glob], "strictEffectProvide")),
  );

const ALL_TRUE: ReadonlyArray<Value> = Array.map(FLOOR, (): Value => "true");

const SUBS_TRUE: ReadonlyArray<Value> = Array.map(SUB_FLAGS, (): Value => "true");

oracleProperty({
  id: "tsconfig-floor",
  owns: ["src/core/tsconfig.ts"],
  law: LAW,
  histories: {
    arbitrary: fc.record({
      workspaces: fc.array(workspaceArbitrary, { minLength: 1, maxLength: 3 }),
      relax: fc.uniqueArray(fc.constantFrom(...RELAXABLE), { maxLength: 3 }),
      effect: fc.boolean(),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_MISSING,
      STATE_NO_TYPESCRIPT,
      STATE_UNRESOLVED,
      STATE_FALSE,
      STATE_UNSET,
      STATE_TEXT,
      STATE_RELAXED,
      STATE_SUB_FALSE,
      STATE_SUB_UNSET,
      STATE_EFFECT_MISSING,
      STATE_EFFECT_PRESENT,
      STATE_EFFECT_HYBRID_PASS,
      STATE_EFFECT_HYBRID_FAIL,
      STATE_TEST_RELAXED,
      STATE_TEST_OTHER_RULE,
      STATE_PAGE_RELAXED,
      STATE_PAGE_OTHER_RULE,
      STATE_WIDER_SCOPE,
      STATE_ORIGIN_UNKNOWN,
      STATE_CLEAN,
    ],
    constructed: [
      {
        name: "every floor verdict across three workspaces with the Effect pack",
        enters: [
          STATE_MISSING,
          STATE_NO_TYPESCRIPT,
          STATE_UNRESOLVED,
          STATE_FALSE,
          STATE_UNSET,
          STATE_TEXT,
          STATE_RELAXED,
          STATE_SUB_FALSE,
          STATE_SUB_UNSET,
          STATE_EFFECT_MISSING,
          STATE_EFFECT_PRESENT,
          STATE_CLEAN,
        ],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              kind: "service",
              hasTypeScript: true,
              hasTsconfig: false,
              tsconfigs: [],
            },
            {
              dir: ".",
              kind: "domain",
              hasTypeScript: false,
              hasTsconfig: false,
              tsconfigs: [{ error: "extends cycle" }],
            },
            {
              dir: "./pkgs/b/",
              kind: "service",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                {
                  floor: ["true", "false", "unset", "text", "false", "true", "true"],
                  subs: ["true", "false", "unset", "true", "true", "true", "true", "true", "true"],
                  plugins: "lenient",
                  origin: "tooling/base.json",
                },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "mixed", origin: null },
              ],
            },
          ],
          relax: ["isolatedModules"],
          effect: true,
        }),
      },
      {
        name: "hybrid kind acceptance and strict kind rejection",
        enters: [
          STATE_ORIGIN_UNKNOWN,
          STATE_EFFECT_MISSING,
          STATE_EFFECT_PRESENT,
          STATE_EFFECT_HYBRID_PASS,
          STATE_EFFECT_HYBRID_FAIL,
        ],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              kind: "ui",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "hybrid", origin: "tsconfig.json" },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideUnrelated", origin: null },
              ],
            },
            {
              dir: ".",
              kind: "service",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "hybrid", origin: "tsconfig.json" },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "missingOne", origin: null },
              ],
            },
            {
              dir: "./pkgs/b/",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "diagOff", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "noSuggestions", origin: null },
              ],
            },
          ],
          relax: [],
          effect: true,
        }),
      },
      {
        name: "plugin flag bypasses and invalid severity shapes",
        enters: [STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "ignoreErrors", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "ignoreWarnings", origin: null },
              ],
            },
            {
              dir: ".",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "nullSeverity", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "unflagged", origin: "tsconfig.json" },
              ],
            },
            {
              dir: "./pkgs/b/",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "scalar", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "impostor", origin: null },
              ],
            },
          ],
          relax: [],
          effect: true,
        }),
      },
      {
        name: "override bypass shapes and valid overrides",
        enters: [STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING, STATE_EFFECT_PRESENT],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideValid", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideNoOpts", origin: null },
              ],
            },
            {
              dir: ".",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideBadList", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideBadEntry", origin: null },
              ],
            },
            {
              dir: "./pkgs/b/",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideBadOpts", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideBadFlag", origin: null },
              ],
            },
          ],
          relax: [],
          effect: true,
        }),
      },
      {
        name: "override severity weakening and unset or empty plugins",
        enters: [STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideBadSev", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideWeaken", origin: null },
              ],
            },
            {
              dir: ".",
              kind: "tooling",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "unset", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "empty", origin: null },
              ],
            },
            {
              dir: "./pkgs/b/",
              kind: "service",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "arraySeverity", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "missingFive", origin: null },
              ],
            },
          ],
          relax: [],
          effect: true,
        }),
      },
      {
        name: "every test and testkit glob relaxes both rules",
        enters: [STATE_TEST_RELAXED, STATE_EFFECT_PRESENT, STATE_CLEAN],
        build: () =>
          scopedHistory("service", [
            ...Array.map(Array.chunksOf(TEST_GLOBS, 3), (globs) =>
              scopedOverride(globs, "strictEffectProvide"),
            ),
            scopedOverride(Array.take(TEST_GLOBS, 1), "asyncFunction"),
            scopedOverride(Array.take(TEST_GLOBS, 1), "asyncFunction", { level: "warning" }),
          ]),
      },
      {
        name: "a missing, empty, or malformed include relaxes nothing",
        enters: [STATE_WIDER_SCOPE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () =>
          scopedHistory(
            "service",
            Array.map([undefined, [], ...MALFORMED_INCLUDES], (include) =>
              scopedOverride(include, "asyncFunction"),
            ),
          ),
      },
      {
        name: "one wider glob beside a test glob relaxes nothing",
        enters: [STATE_WIDER_SCOPE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => widerScopes("**/*.test.ts", Array.take(WIDER_GLOBS, 6)),
      },
      {
        name: "a glob that only resembles a test glob relaxes nothing",
        enters: [STATE_WIDER_SCOPE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => widerScopes("**/*.test.ts", Array.drop(WIDER_GLOBS, 6)),
      },
      {
        name: "a test-only override relaxes no other rule and no flag",
        enters: [STATE_TEST_OTHER_RULE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () =>
          scopedHistory("tooling", [
            scopedOverride(["**/*.test.ts"], "floatingEffect"),
            scopedOverride(["**/*.testkit.ts"], "strictEffectProvide", { diagnostics: false }),
            scopedOverride(["src/**"], "asyncFunction"),
          ]),
      },
      {
        name: "every page-script glob relaxes the fifteen browser rules",
        enters: [STATE_PAGE_RELAXED, STATE_EFFECT_PRESENT, STATE_CLEAN],
        build: () =>
          scopedHistory("service", [
            ...Array.map(PAGE_SCRIPT_GLOBS, (glob) =>
              scopedOverride([glob], "globalFetch", { rules: PAGE_SCRIPT_RULES }),
            ),
            scopedOverride(Array.take(PAGE_SCRIPT_GLOBS, 3), "globalFetch", {
              rules: PAGE_SCRIPT_RULES,
              level: "warning",
            }),
          ]),
      },
      {
        name: "a page-script override relaxes no other rule",
        enters: [STATE_PAGE_OTHER_RULE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () =>
          scopedHistory(
            "service",
            Array.map(FIXED_RULES, (rule) => scopedOverride(["**/*.page-script.ts"], rule)),
          ),
      },
      {
        name: "a glob that only resembles a page-script glob relaxes nothing",
        enters: [STATE_WIDER_SCOPE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => widerScopes("**/*.page-script.ts", PAGE_SCRIPT_LOOKALIKES),
      },
      {
        name: "page-script and other globs in one override relax nothing",
        enters: [STATE_WIDER_SCOPE, STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => widerScopes("**/*.page-script.ts", ["**/*.ts", "src/**", "**/*.test.ts"]),
      },
      {
        name: "override with flags only passes",
        enters: [STATE_EFFECT_PRESENT, STATE_CLEAN],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              kind: "service",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "overrideFlagOnly", origin: null },
              ],
            },
          ],
          relax: [],
          effect: true,
        }),
      },
    ],
  },
  model: (history) => expectedSummary(owedFor(history)),
  driver: (history, observe) => {
    observe(
      "findings",
      attempt(() =>
        evaluateTsconfigs(workspacesOf(history), { relax: history.relax, effect: history.effect }),
      ),
    );
  },
  check: (history, observations, expected) =>
    differs(
      "findings",
      "tsconfig findings",
      summarized(observed(observations, "findings")?.value, owedFor(history)),
      expected,
    ) ?? pass,
  reached: (history) => historyStates(history),
  calibrations: [
    {
      name: "accepting a tsconfig that turns noUncheckedIndexedAccess off fails",
      law: "tsconfig findings",
      history: { constructed: "every floor verdict across three workspaces with the Effect pack" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "findings" ? { ...observation, value: [] } : observation,
        ),
    },
  ],
});
