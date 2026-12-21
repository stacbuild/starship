import { Schema } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { CoreRuleId, PolicyFinding } from "./diagnostics.ts";
import { pathSegments } from "./glob.ts";
import { RelaxableFlag } from "./packs.ts";

export const RELAXABLE_TSCONFIG_FLAGS: ReadonlyArray<RelaxableFlag> = RelaxableFlag.literals;

export const TSCONFIG_FLOOR_FLAGS: ReadonlyArray<string> = ["strict", ...RELAXABLE_TSCONFIG_FLAGS];

export const STRICT_SUB_FLAGS: ReadonlyArray<string> = [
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

export type TsconfigValue = Schema.Json;

export type ResolvedTsconfig =
  | {
      readonly file: string;
      readonly options: Readonly<Record<string, TsconfigValue>>;
      readonly origins: Readonly<Record<string, string>>;
    }
  | { readonly file: string; readonly error: string };

export type TsconfigWorkspace = {
  readonly workspace: string;
  readonly dir: string;
  readonly hasTypeScript: boolean;
  readonly hasTsconfig: boolean;
  readonly tsconfigs: ReadonlyArray<ResolvedTsconfig>;
};

export type TsconfigFloorOptions = {
  readonly relax: ReadonlyArray<RelaxableFlag>;
  readonly effect: boolean;
};

type Resolved = Exclude<ResolvedTsconfig, { readonly error: string }>;

const isList = Schema.is(Schema.Array(Schema.Unknown));

const isEffectLanguageService = Schema.is(
  Schema.Struct({
    name: Schema.Literal("@effect/language-service"),
    ignoreEffectSuggestionsInTscExitCode: Schema.Literal(false),
  }),
);

function finding(rule: CoreRuleId, file: string, detail: string): PolicyFinding {
  return { rule, file, detail: `${file}: ${detail}`, meta: CORE_RULE_META[rule] };
}

function missingFinding(workspace: string, file: string): PolicyFinding {
  return {
    rule: "starship/tsconfig-missing",
    file,
    detail: `${workspace} holds TypeScript files but has no ${file}`,
    meta: CORE_RULE_META["starship/tsconfig-missing"],
  };
}

function setting(tsconfig: Resolved, key: string): string {
  const value = tsconfig.options[key];
  const origin = tsconfig.origins[key];
  return value === undefined
    ? `${key} is unset`
    : `${key} resolves to ${JSON.stringify(value)}${origin === undefined ? "" : `, set in ${origin}`}`;
}

function floorFindings(
  tsconfig: Resolved,
  options: TsconfigFloorOptions,
): ReadonlyArray<PolicyFinding> {
  const relaxed: ReadonlyArray<string> = options.relax;
  const plugins = tsconfig.options.plugins;
  return [
    ...TSCONFIG_FLOOR_FLAGS.flatMap((flag) =>
      tsconfig.options[flag] === true || relaxed.includes(flag)
        ? []
        : [
            finding(
              "starship/tsconfig-floor",
              tsconfig.file,
              `${setting(tsconfig, flag)}; the floor requires true`,
            ),
          ],
    ),
    ...STRICT_SUB_FLAGS.flatMap((flag) =>
      tsconfig.options[flag] === false
        ? [
            finding(
              "starship/tsconfig-floor",
              tsconfig.file,
              `${setting(tsconfig, flag)}; strict mode requires it on`,
            ),
          ]
        : [],
    ),
    ...(!options.effect || (isList(plugins) && plugins.some(isEffectLanguageService))
      ? []
      : [
          finding(
            "starship/tsconfig-effect-plugin",
            tsconfig.file,
            `${setting(tsconfig, "plugins")}, and no @effect/language-service plugin sets ignoreEffectSuggestionsInTscExitCode to false`,
          ),
        ]),
  ];
}

export function evaluateTsconfigs(
  workspaces: ReadonlyArray<TsconfigWorkspace>,
  options: TsconfigFloorOptions,
): ReadonlyArray<PolicyFinding> {
  return workspaces.flatMap((workspace) => [
    ...(workspace.hasTypeScript && !workspace.hasTsconfig
      ? [
          missingFinding(
            workspace.workspace,
            [...pathSegments(workspace.dir), "tsconfig.json"].join("/"),
          ),
        ]
      : []),
    ...workspace.tsconfigs.flatMap((tsconfig) =>
      "error" in tsconfig
        ? [finding("starship/tsconfig-unresolved", tsconfig.file, tsconfig.error)]
        : floorFindings(tsconfig, options),
    ),
  ]);
}
