import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Result, Schema } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { CoreRuleId } from "./diagnostics.ts";
import type { RelaxableFlag } from "./packs.ts";
import { evaluateTsconfigs } from "./tsconfig.ts";
import type { ResolvedTsconfig, TsconfigValue, TsconfigWorkspace } from "./tsconfig.ts";

const LAW = {
  statement: [
    "A workspace with a TypeScript file and no tsconfig gets a missing finding.",
    "A tsconfig with an unreadable extends chain gets an unresolved finding.",
    "Every other tsconfig gets one floor finding for each of these:",
    "- A floor flag that does not resolve to true, unless the config relaxes it.",
    "- A strict sub-flag that resolves to false.",
    "The floor covers strict mode, unchecked indexed access, exact optional properties, and verbatim module syntax.",
    "It also covers isolated modules, implicit overrides, and switch fallthrough.",
    "With the Effect pack, a tsconfig needs the Effect plugin with suggestions that fail the build.",
    "Each finding names the file and the chain file that set the value.",
  ].join("\n"),
  authority:
    "Starship M2 blueprint, section 1.5 (tsconfig presets and floor: floor flags, strict sub-flags, relax, and the Effect plugin check), rule table for starship/tsconfig-missing, tsconfig-unresolved, tsconfig-floor, and tsconfig-effect-plugin.",
  limits:
    "Up to three workspaces with up to two resolved tsconfigs each; option values are true, false, the string true, or unset; plugins come from a fixed pool of lists and non-lists; origins are known for every set option or for none. The law judges resolved options as given, not how the resolver merges an extends chain.",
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

const EFFECT_PLUGIN = {
  name: "@effect/language-service",
  ignoreEffectSuggestionsInTscExitCode: false,
};

type PluginPlan =
  "unset" | "empty" | "effect" | "mixed" | "lenient" | "unflagged" | "impostor" | "scalar";

const PLUGINS: Readonly<Record<PluginPlan, TsconfigValue | undefined>> = {
  unset: undefined,
  empty: [],
  effect: [EFFECT_PLUGIN],
  mixed: [{ name: "other" }, { ...EFFECT_PLUGIN, diagnosticSeverity: {} }],
  lenient: [{ name: "@effect/language-service", ignoreEffectSuggestionsInTscExitCode: true }],
  unflagged: [{ name: "@effect/language-service" }],
  impostor: [{ name: "other", ignoreEffectSuggestionsInTscExitCode: false }],
  scalar: "@effect/language-service",
};

type Value = "true" | "false" | "text" | "unset";

type TsconfigPlan =
  | { readonly error: string }
  | {
      readonly floor: ReadonlyArray<Value>;
      readonly subs: ReadonlyArray<Value>;
      readonly plugins: PluginPlan;
      readonly origin: string | null;
    };

type WorkspacePlan = {
  readonly dir: string;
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
  observations.find((observation) => observation.checkpoint === checkpoint);

const valueOf = (value: Value): TsconfigValue | undefined =>
  value === "true" ? true : value === "false" ? false : value === "text" ? "true" : undefined;

const nameOf = (index: number): string => `@acme/w${index}`;

const fileOf = (dir: string, index: number): string =>
  [
    ...dir.split("/").filter((segment) => segment !== "" && segment !== "."),
    index === 0 ? "tsconfig.json" : `tsconfig.${index}.json`,
  ].join("/");

const resolvedOf = (plan: TsconfigPlan, file: string): ResolvedTsconfig => {
  if ("error" in plan) {
    return { file, error: plan.error };
  }
  const entries: ReadonlyArray<readonly [string, TsconfigValue | undefined]> = [
    ...FLOOR.map((flag, index): readonly [string, TsconfigValue | undefined] => [
      flag,
      valueOf(plan.floor[index] ?? "unset"),
    ]),
    ...SUB_FLAGS.map((flag, index): readonly [string, TsconfigValue | undefined] => [
      flag,
      valueOf(plan.subs[index] ?? "unset"),
    ]),
    ["plugins", PLUGINS[plan.plugins]],
  ];
  const set = entries.flatMap(([key, value]): ReadonlyArray<readonly [string, TsconfigValue]> =>
    value === undefined ? [] : [[key, value]],
  );
  const origin = plan.origin;
  return {
    file,
    options: Object.fromEntries(set),
    origins: origin === null ? {} : Object.fromEntries(set.map(([key]) => [key, origin])),
  };
};

const workspacesOf = (history: TsconfigHistory): ReadonlyArray<TsconfigWorkspace> =>
  history.workspaces.map((plan, index) => ({
    workspace: nameOf(index),
    dir: plan.dir,
    hasTypeScript: plan.hasTypeScript,
    hasTsconfig: plan.hasTsconfig,
    tsconfigs: plan.tsconfigs.map((tsconfig, position) =>
      resolvedOf(tsconfig, fileOf(plan.dir, position)),
    ),
  }));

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

const effectSatisfied = (plan: PluginPlan): boolean => plan === "effect" || plan === "mixed";

const missingOwed = (workspace: WorkspacePlan, index: number): Owed => ({
  rule: "starship/tsconfig-missing",
  file: fileOf(workspace.dir, 0),
  mentions: [nameOf(index), "tsconfig.json"],
});

const owedFor = (history: TsconfigHistory): ReadonlyArray<Owed> =>
  history.workspaces.flatMap((workspace, index) => [
    ...(workspace.hasTypeScript && !workspace.hasTsconfig ? [missingOwed(workspace, index)] : []),
    ...workspace.tsconfigs.flatMap((plan, position): ReadonlyArray<Owed> => {
      const file = fileOf(workspace.dir, position);
      if ("error" in plan) {
        return [{ rule: "starship/tsconfig-unresolved", file, mentions: [file, plan.error] }];
      }
      const floor = FLOOR.flatMap((flag, flagIndex): ReadonlyArray<Owed> => {
        const value = plan.floor[flagIndex] ?? "unset";
        const relaxed = history.relax.some((relaxedFlag) => relaxedFlag === flag);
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
      const subs = SUB_FLAGS.flatMap((flag, flagIndex): ReadonlyArray<Owed> => {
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
      const effect: ReadonlyArray<Owed> =
        history.effect && !effectSatisfied(plan.plugins)
          ? [
              {
                rule: "starship/tsconfig-effect-plugin",
                file,
                mentions: [
                  file,
                  "@effect/language-service",
                  pluginsSet ? "plugins resolves to" : "plugins is unset",
                  ...(pluginsSet && plan.origin !== null ? [`set in ${plan.origin}`] : []),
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
    : decoded.success.map((found, index) => ({
        rule: found.rule,
        file: found.file,
        meta: found.meta,
        missing: (owed[index]?.mentions ?? []).filter((mention) => !found.detail.includes(mention)),
        clean: !found.detail.includes("undefined") && !found.detail.includes("\n"),
      }));
};

const expectedSummary = (owed: ReadonlyArray<Owed>): ReadonlyArray<Summary> =>
  owed.map((finding) => ({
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
const STATE_ORIGIN_UNKNOWN = "origin-unknown";
const STATE_CLEAN = "tsconfig-meets-the-floor";

const historyStates = (history: TsconfigHistory): ReadonlyArray<string> =>
  history.workspaces
    .flatMap((workspace) => [
      workspace.hasTypeScript && !workspace.hasTsconfig ? STATE_MISSING : "",
      !workspace.hasTypeScript && !workspace.hasTsconfig ? STATE_NO_TYPESCRIPT : "",
      ...workspace.tsconfigs.flatMap((plan) => {
        if ("error" in plan) {
          return [STATE_UNRESOLVED];
        }
        const relaxed = (flag: string): boolean => history.relax.some((item) => item === flag);
        const open = FLOOR.map((flag, index) => ({ flag, value: plan.floor[index] ?? "unset" }));
        const clean =
          open.every(({ flag, value }) => value === "true" || relaxed(flag)) &&
          !plan.subs.includes("false") &&
          (!history.effect || effectSatisfied(plan.plugins));
        return [
          open.some(({ flag, value }) => value === "false" && !relaxed(flag)) ? STATE_FALSE : "",
          open.some(({ flag, value }) => value === "unset" && !relaxed(flag)) ? STATE_UNSET : "",
          open.some(({ flag, value }) => value === "text" && !relaxed(flag)) ? STATE_TEXT : "",
          open.some(({ flag, value }) => value !== "true" && relaxed(flag)) ? STATE_RELAXED : "",
          plan.subs.includes("false") ? STATE_SUB_FALSE : "",
          plan.subs.includes("unset") ? STATE_SUB_UNSET : "",
          history.effect && !effectSatisfied(plan.plugins) ? STATE_EFFECT_MISSING : "",
          history.effect && effectSatisfied(plan.plugins) ? STATE_EFFECT_PRESENT : "",
          plan.origin === null && !clean ? STATE_ORIGIN_UNKNOWN : "",
          clean ? STATE_CLEAN : "",
        ];
      }),
    ])
    .filter((state) => state !== "");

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
  "effect",
  "mixed",
  "lenient",
  "unflagged",
  "impostor",
  "scalar",
];

const tsconfigArbitrary: fc.Arbitrary<TsconfigPlan> = fc.oneof(
  { weight: 1, arbitrary: fc.record({ error: fc.constantFrom("extends cycle", "no such file") }) },
  {
    weight: 5,
    arbitrary: fc.record({
      floor: fc.array(valueArbitrary, { minLength: FLOOR.length, maxLength: FLOOR.length }),
      subs: fc.array(subArbitrary, { minLength: SUB_FLAGS.length, maxLength: SUB_FLAGS.length }),
      plugins: fc.constantFrom(...PLUGIN_PLANS),
      origin: fc.option(fc.constantFrom("tooling/base.json", "tsconfig.json"), { nil: null }),
    }),
  },
);

const workspaceArbitrary: fc.Arbitrary<WorkspacePlan> = fc.record({
  dir: fc.constantFrom(".", "pkgs/a", "./pkgs/b/"),
  hasTypeScript: fc.boolean(),
  hasTsconfig: fc.boolean(),
  tsconfigs: fc.array(tsconfigArbitrary, { maxLength: 2 }),
});

const ALL_TRUE: ReadonlyArray<Value> = FLOOR.map((): Value => "true");

const SUBS_TRUE: ReadonlyArray<Value> = SUB_FLAGS.map((): Value => "true");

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
            { dir: "pkgs/a", hasTypeScript: true, hasTsconfig: false, tsconfigs: [] },
            {
              dir: ".",
              hasTypeScript: false,
              hasTsconfig: false,
              tsconfigs: [{ error: "extends cycle" }],
            },
            {
              dir: "./pkgs/b/",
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
        name: "an unknown origin and every plugin shape without a passing entry",
        enters: [STATE_ORIGIN_UNKNOWN, STATE_EFFECT_MISSING],
        build: () => ({
          workspaces: [
            {
              dir: "pkgs/a",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "scalar", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "unflagged", origin: "tsconfig.json" },
              ],
            },
            {
              dir: ".",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "impostor", origin: null },
                { floor: ALL_TRUE, subs: SUBS_TRUE, plugins: "unset", origin: null },
              ],
            },
            {
              dir: "./pkgs/b/",
              hasTypeScript: true,
              hasTsconfig: true,
              tsconfigs: [
                {
                  floor: ["false", "false", "true", "true", "true", "true", "true"],
                  subs: SUBS_TRUE,
                  plugins: "empty",
                  origin: null,
                },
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
        observations.map((observation) =>
          observation.checkpoint === "findings" ? { ...observation, value: [] } : observation,
        ),
    },
  ],
});
