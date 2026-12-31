import { Array, Function, Option, Predicate, Record, Schema } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { CoreRuleId, PolicyFinding } from "./diagnostics.ts";
import { pathSegments } from "./glob.ts";
import { RelaxableFlag } from "./packs.ts";
import type { StarshipKind } from "./schema.ts";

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

export const HYBRID_EFFECT_KINDS: ReadonlyArray<StarshipKind> = ["ui", "tooling"];

export const EFFECT_HYBRID_RULES: ReadonlyArray<string> = [
  "abortControllerInEffect",
  "acquireReleaseDisposable",
  "allOfMapToForEach",
  "anyUnknownInErrorContext",
  "catchAllTagDispatchToCatchTag",
  "catchAllToMapError",
  "catchChainToFirstSuccessOf",
  "catchConditionalRefailToCatchIf",
  "catchDieToOrDie",
  "catchIfTagToCatchTag",
  "catchRefailToTapError",
  "catchTagToCatchReason",
  "catchToIgnore",
  "catchToOrElseSucceed",
  "catchUnfailableEffect",
  "classSelfMismatch",
  "cryptoRandomUUIDInEffect",
  "deterministicKeys",
  "duplicatePackage",
  "effectDoNotation",
  "effectFnIife",
  "effectFnImplicitAny",
  "effectFnOpportunity",
  "effectGenUsesAdapter",
  "effectInFailure",
  "effectInVoidSuccess",
  "effectMapFlatten",
  "effectMapVoid",
  "effectSleepZeroToYieldNow",
  "effectSucceedWithUndefined",
  "effectSucceedWithVoid",
  "effectTryWithoutCatch",
  "errorPayloadShadowsName",
  "experimentalApiUsage",
  "extendsNativeError",
  "failCauseToConstructor",
  "flatMapConditionalToFilterOrFail",
  "flatMapIdentityToFlatten",
  "flatMapIgnoredParamToAndThen",
  "flatMapMapToZipWith",
  "flatMapProvideServiceToProvideServiceEffect",
  "flatMapToMap",
  "flatMapToTap",
  "floatingEffect",
  "floatingEffectInVitest",
  "forLoopPushToForEach",
  "genericEffectServices",
  "globalConsoleInEffect",
  "globalDateInEffect",
  "globalErrorInEffectCatch",
  "globalErrorInEffectFailure",
  "globalFetchInEffect",
  "globalJson",
  "globalJsonInEffect",
  "globalRandomInEffect",
  "globalTimersInEffect",
  "instanceOfSchema",
  "layerMergeAllWithDependencies",
  "lazyEffect",
  "lazyPromiseInEffectSync",
  "leakingRequirements",
  "manualMetricTapToTrack",
  "mapConstToAs",
  "mapMapErrorToMapBoth",
  "mapSomeCatchNoSuchElement",
  "mapSomeToAsSome",
  "matchBooleanToIsSuccess",
  "matchEffectToMapBoth",
  "matchEffectToMatch",
  "matchToResultOrOption",
  "missedPipeableOpportunity",
  "missingConcurrencyOption",
  "missingEffectContext",
  "missingEffectError",
  "missingLayerContext",
  "missingPipeableSignature",
  "missingReturnYieldStar",
  "missingStarInYieldEffectGen",
  "multipleCatchTag",
  "multipleEffectProvide",
  "nestedEffectGenYield",
  "newSchemaClass",
  "nonObjectEffectServiceType",
  "obsoleteMatchImport",
  "obsoleteSchemaImport",
  "onExitFailureToOnError",
  "optionMatchToFromOption",
  "outdatedApi",
  "overriddenSchemaConstructor",
  "preferBarrelImport",
  "preferEffectArray",
  "preferEffectRecord",
  "preferEffectString",
  "preferSchemaTaggedError",
  "preferSchemaTypeProperty",
  "preferSucceedSomeOrNone",
  "preferTypedSchemaDecoder",
  "preferUnsafeConstructor",
  "processEnvInEffect",
  "promiseAllInEffect",
  "promiseInEffectSuccess",
  "promiseRaceInEffect",
  "provideLayerSucceedToProvideService",
  "provideMergeAllToArray",
  "raceFirstWithSleepToTimeout",
  "redundantMapError",
  "redundantOrDie",
  "redundantSchemaTagIdentifier",
  "resultMatchToFromResult",
  "returnEffectInGen",
  "runEffectInsideEffect",
  "runOfExitToRunExit",
  "schemaClassMissingBrand",
  "schemaClassObjectLiteral",
  "schemaLiteralNonFinite",
  "schemaNumber",
  "schemaOpaqueInstanceMember",
  "schemaStructWithTag",
  "schemaSync",
  "schemaSyncInEffect",
  "scopeInLayerEffect",
  "serviceNotAsClass",
  "strictBooleanExpressions",
  "strictEffectProvide",
  "suspendFailToFailSync",
  "syncToSucceed",
  "timeoutCatchTagToTimeoutOrElse",
  "tryCatchInEffectGen",
  "typeUnionToSchemaUnion",
  "unknownInEffectCatch",
  "unnecessaryArrowBlock",
  "unnecessaryEffectGen",
  "unnecessaryFailYieldableError",
  "unnecessaryPipe",
  "unnecessaryPipeChain",
  "unnecessaryTypeofType",
  "unsafeEffectTypeAssertion",
  "unstableApiUsage",
  "yieldInCallArgument",
];

export const EFFECT_STRICT_ONLY_RULES: ReadonlyArray<string> = [
  "asyncFunction",
  "cryptoRandomUUID",
  "globalConsole",
  "globalDate",
  "globalFetch",
  "globalRandom",
  "globalTimers",
  "newPromise",
  "nodeBuiltinImport",
  "processEnv",
];

export const EFFECT_STRICT_RULES: ReadonlyArray<string> = [
  ...EFFECT_HYBRID_RULES,
  ...EFFECT_STRICT_ONLY_RULES,
];

const TEST_RELAXABLE_RULES: ReadonlyArray<string> = ["asyncFunction", "strictEffectProvide"];

const TEST_FILE_GLOB = /\.(?:test|testkit)\.(?:ts|tsx|mts|cts)$/;

const PAGE_SCRIPT_RELAXABLE_RULES: ReadonlyArray<string> = [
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

const PAGE_SCRIPT_FILE_GLOB = /\.page-script\.(?:ts|mts|cts)$/;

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
  readonly kind?: StarshipKind;
  readonly hasTypeScript: boolean;
  readonly hasTsconfig: boolean;
  readonly tsconfigs: ReadonlyArray<ResolvedTsconfig>;
};

export type TsconfigFloorOptions = {
  readonly relax: ReadonlyArray<RelaxableFlag>;
  readonly effect: boolean;
};

type Resolved = Exclude<ResolvedTsconfig, { readonly error: string }>;

type JsonObject = Readonly<Record<string, Schema.Json>>;

const isList = Schema.is(Schema.Array(Schema.Json));

const isJsonObject = (value: Schema.Json | undefined): value is JsonObject =>
  Predicate.isObject(value);

const isEffectPluginEntry = (value: Schema.Json): value is JsonObject =>
  isJsonObject(value) && value.name === "@effect/language-service";

const isBooleanOrUnset = (value: Schema.Json | undefined, expected: boolean): boolean =>
  value === undefined || value === expected;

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

function formatSettingValue(value: TsconfigValue): string {
  return Predicate.isString(value) ? `"${value}"` : `${value}`;
}

function setting(tsconfig: Resolved, key: string): string {
  const value = tsconfig.options[key];
  const origin = tsconfig.origins[key];
  return value === undefined
    ? `${key} is unset`
    : `${key} resolves to ${formatSettingValue(value)}${origin === undefined ? "" : `, set in ${origin}`}`;
}

function pluginOriginLabel(tsconfig: Resolved): string {
  const origin = tsconfig.origins.plugins;
  return tsconfig.options.plugins === undefined
    ? "plugins is unset"
    : origin === undefined
      ? "plugins"
      : `plugins (set in ${origin})`;
}

function requiredRulesFor(kind: StarshipKind | undefined): ReadonlyArray<string> {
  return kind !== undefined && Array.contains(HYBRID_EFFECT_KINDS, kind)
    ? EFFECT_HYBRID_RULES
    : EFFECT_STRICT_RULES;
}

function checkPluginFlags(plugin: JsonObject, requireSuggestionsFlag: boolean): string | undefined {
  if (!isBooleanOrUnset(plugin.diagnostics, true)) {
    return "diagnostics must not be disabled";
  }
  if (!isBooleanOrUnset(plugin.includeSuggestionsInTsc, true)) {
    return "includeSuggestionsInTsc must not be disabled";
  }
  if (!isBooleanOrUnset(plugin.ignoreEffectErrorsInTscExitCode, false)) {
    return "ignoreEffectErrorsInTscExitCode must be false";
  }
  if (!isBooleanOrUnset(plugin.ignoreEffectWarningsInTscExitCode, false)) {
    return "ignoreEffectWarningsInTscExitCode must be false";
  }
  const suggestions = plugin.ignoreEffectSuggestionsInTscExitCode;
  if (requireSuggestionsFlag ? suggestions !== false : !isBooleanOrUnset(suggestions, false)) {
    return "ignoreEffectSuggestionsInTscExitCode must be false";
  }
  return undefined;
}

function formatRuleSample(rules: ReadonlyArray<string>): string {
  const head = Array.take(rules, 5);
  const tail = rules.length > 5 ? ` (+${rules.length - 5} more)` : "";
  return `${Array.join(head, ", ")}${tail}`;
}

function isScopedTo(include: Schema.Json | undefined, files: RegExp): boolean {
  return (
    isList(include) &&
    include.length > 0 &&
    Array.every(include, (glob) => Predicate.isString(glob) && files.test(glob))
  );
}

function relaxableRules(include: Schema.Json | undefined): ReadonlyArray<string> {
  if (isScopedTo(include, TEST_FILE_GLOB)) {
    return TEST_RELAXABLE_RULES;
  }
  return isScopedTo(include, PAGE_SCRIPT_FILE_GLOB) ? PAGE_SCRIPT_RELAXABLE_RULES : [];
}

function checkOverrides(
  overrides: Schema.Json,
  requiredSet: ReadonlySet<string>,
): string | undefined {
  if (!isList(overrides)) {
    return "overrides must be an array";
  }
  for (const entry of overrides) {
    if (!isJsonObject(entry)) {
      return "overrides entry must be an object";
    }
    const opts = entry.options;
    if (opts === undefined) {
      continue;
    }
    if (!isJsonObject(opts)) {
      return "overrides options must be an object";
    }
    const flagIssue = checkPluginFlags(opts, false);
    if (flagIssue !== undefined) {
      return `overrides violates ${flagIssue}`;
    }
    const severity = opts.diagnosticSeverity;
    if (severity === undefined) {
      continue;
    }
    if (!isJsonObject(severity)) {
      return "overrides diagnosticSeverity must be an object";
    }
    const relaxable = relaxableRules(entry.include);
    for (const [rule, level] of Record.toEntries(severity)) {
      if (requiredSet.has(rule) && level !== "error" && !Array.contains(relaxable, rule)) {
        return `overrides weakens required rule ${rule}`;
      }
    }
  }
  return undefined;
}

function effectPluginReason(
  tsconfig: Resolved,
  kind: StarshipKind | undefined,
): string | undefined {
  const plugins = tsconfig.options.plugins;
  if (!isList(plugins)) {
    return "no @effect/language-service plugin is configured";
  }
  const plugin = Array.findFirst(plugins, isEffectPluginEntry);
  if (Option.isNone(plugin)) {
    return "no @effect/language-service plugin is configured";
  }
  const flagIssue = checkPluginFlags(plugin.value, true);
  if (flagIssue !== undefined) {
    return flagIssue;
  }
  const severity = plugin.value.diagnosticSeverity;
  if (!isJsonObject(severity)) {
    return "diagnosticSeverity must set all required rules to error";
  }
  const required = requiredRulesFor(kind);
  const missing = Array.filter(required, (rule) => severity[rule] !== "error");
  if (missing.length > 0) {
    return `missing or non-error required rule(s) (${missing.length}): ${formatRuleSample(missing)}`;
  }
  if (plugin.value.overrides !== undefined) {
    return checkOverrides(plugin.value.overrides, new Set(required));
  }
  return undefined;
}

function floorFindings(
  tsconfig: Resolved,
  kind: StarshipKind | undefined,
  options: TsconfigFloorOptions,
): ReadonlyArray<PolicyFinding> {
  const relaxed: ReadonlyArray<string> = options.relax;
  const effectReason = options.effect ? effectPluginReason(tsconfig, kind) : undefined;
  return [
    ...Array.flatMap(TSCONFIG_FLOOR_FLAGS, (flag) =>
      tsconfig.options[flag] === true || Array.contains(relaxed, flag)
        ? []
        : [
            finding(
              "starship/tsconfig-floor",
              tsconfig.file,
              `${setting(tsconfig, flag)}; the floor requires true`,
            ),
          ],
    ),
    ...Array.flatMap(STRICT_SUB_FLAGS, (flag) =>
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
    ...(effectReason === undefined
      ? []
      : [
          finding(
            "starship/tsconfig-effect-plugin",
            tsconfig.file,
            `${pluginOriginLabel(tsconfig)}: @effect/language-service ${effectReason}`,
          ),
        ]),
  ];
}

export const evaluateTsconfigs: {
  (
    options: TsconfigFloorOptions,
  ): (workspaces: ReadonlyArray<TsconfigWorkspace>) => ReadonlyArray<PolicyFinding>;
  (
    workspaces: ReadonlyArray<TsconfigWorkspace>,
    options: TsconfigFloorOptions,
  ): ReadonlyArray<PolicyFinding>;
} = Function.dual(
  2,
  (
    workspaces: ReadonlyArray<TsconfigWorkspace>,
    options: TsconfigFloorOptions,
  ): ReadonlyArray<PolicyFinding> =>
    Array.flatMap(workspaces, (workspace) => [
      ...(workspace.hasTypeScript && !workspace.hasTsconfig
        ? [
            missingFinding(
              workspace.workspace,
              Array.join([...pathSegments(workspace.dir), "tsconfig.json"], "/"),
            ),
          ]
        : []),
      ...Array.flatMap(workspace.tsconfigs, (tsconfig) =>
        "error" in tsconfig
          ? [finding("starship/tsconfig-unresolved", tsconfig.file, tsconfig.error)]
          : floorFindings(tsconfig, workspace.kind, options),
      ),
    ]),
);
