import { fileURLToPath } from "node:url";
import type { StarshipKind } from "../core/index.ts";

export type { OracleFixSafety, OracleFixWay, OracleRuleId, OracleRuleMeta } from "./meta.ts";
export { formatOracleMessage, ORACLE_RULE_META, oracleMessage } from "./meta.ts";
export { DEFAULT_TEST_HARNESSES } from "./plugin.ts";

export type OracleJsPluginDescriptor = {
  readonly name: string;
  readonly specifier: string;
};

export type OracleWorkspaceOption = {
  readonly name: string;
  readonly dir: string;
  readonly kind: StarshipKind;
  readonly db?: string;
  readonly uiServerPaths?: ReadonlyArray<string>;
  readonly domainReads?: boolean;
  readonly sharedSchemas?: boolean;
  readonly vendorParsers?: boolean;
  readonly vendorDrivers?: boolean;
  readonly featuresFrom?: string;
};

export type LawFeatureOptions = {
  readonly root?: string;
  readonly workspaces: ReadonlyArray<OracleWorkspaceOption>;
};

export type RequireOracleTestsOptions = {
  readonly root?: string;
  readonly workspaces?: ReadonlyArray<OracleWorkspaceOption>;
  readonly e2e?: ReadonlyArray<string>;
  readonly harnesses?: ReadonlyArray<string>;
  readonly checkUiBrowserPureModules?: boolean;
};

export type OracleLintOptions = {
  readonly requireOracleTests?: RequireOracleTestsOptions;
  readonly envPrefix?: string;
  readonly testHarnesses?: ReadonlyArray<string>;
  readonly maxStatementChars?: number | false;
  readonly banFakeAttribution?: boolean;
  readonly maxWords?: number;
  readonly allowTerms?: ReadonlyArray<string>;
  readonly features?: LawFeatureOptions;
};

export type OracleRuleOption = Readonly<
  Record<
    string,
    string | number | boolean | ReadonlyArray<string> | ReadonlyArray<OracleWorkspaceOption>
  >
>;

export type OracleRuleEntry = "error" | "off" | readonly ["error", OracleRuleOption];

export const ORACLE_PLUGIN_NAME = "oracle";

export const ORACLE_PLUGIN_SPECIFIER = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/oracle/plugin"),
);

export const ORACLE_RULES = {
  "oracle/no-direct-tanstack": "error",
  "oracle/no-unit-test": "error",
  "oracle/oracle-property-only": "error",
  "oracle/pure-model": "error",
  "oracle/replayable-seed": "error",
  "oracle/probe-form": "error",
  "oracle/require-oracle-tests": "error",
  "oracle/law-concise": "error",
  "oracle/no-fake-attribution": "error",
  "oracle/no-readme-authority": "error",
  "oracle/law-readability": "error",
  "oracle/no-declaration-only-law": "error",
  "oracle/no-redundant-callee-law": "error",
  "oracle/no-sibling-law-sprawl": "error",
  "oracle/law-feature": "off",
  "no-unused-expressions": ["error", { allowShortCircuit: true }],
} as const;

export function createOracleJsPlugin(): OracleJsPluginDescriptor {
  return { name: ORACLE_PLUGIN_NAME, specifier: ORACLE_PLUGIN_SPECIFIER };
}

type MutableReadabilityOption = {
  maxWords?: number;
  allowTerms?: ReadonlyArray<string>;
};

function readabilityEntry({ maxWords, allowTerms }: OracleLintOptions): OracleRuleEntry {
  if (maxWords === undefined && allowTerms === undefined) {
    return "error";
  }
  const option: MutableReadabilityOption = {};
  if (maxWords !== undefined) {
    option.maxWords = maxWords;
  }
  if (allowTerms !== undefined) {
    option.allowTerms = [...allowTerms];
  }
  return ["error", option];
}

type MutableRequireOracleTestsOption = {
  root?: string;
  workspaces?: ReadonlyArray<OracleWorkspaceOption>;
  e2e?: ReadonlyArray<string>;
  harnesses?: ReadonlyArray<string>;
  checkUiBrowserPureModules?: boolean;
};

function requireOracleTestsEntry(
  options: RequireOracleTestsOptions,
  testHarnesses: ReadonlyArray<string> | undefined,
): OracleRuleEntry {
  const option: MutableRequireOracleTestsOption = {};
  if (options.root !== undefined) {
    option.root = options.root;
  }
  if (options.workspaces !== undefined) {
    option.workspaces = [...options.workspaces];
  }
  if (options.e2e !== undefined) {
    option.e2e = [...options.e2e];
  }
  const harnesses = options.harnesses ?? testHarnesses;
  if (harnesses !== undefined) {
    option.harnesses = [...harnesses];
  }
  if (options.checkUiBrowserPureModules !== undefined) {
    option.checkUiBrowserPureModules = options.checkUiBrowserPureModules;
  }
  return ["error", option];
}

export type OracleRules = Record<keyof typeof ORACLE_RULES, OracleRuleEntry>;

export function oracleRules(options: OracleLintOptions = {}): Readonly<OracleRules> {
  const rules: OracleRules = {
    ...ORACLE_RULES,
    "oracle/law-readability": readabilityEntry(options),
  };
  if (options.envPrefix !== undefined) {
    rules["oracle/replayable-seed"] = ["error", { envPrefix: options.envPrefix }];
  }
  if (options.testHarnesses !== undefined) {
    rules["oracle/no-unit-test"] = ["error", { harnesses: [...options.testHarnesses] }];
  }
  if (options.requireOracleTests !== undefined) {
    rules["oracle/require-oracle-tests"] = requireOracleTestsEntry(
      options.requireOracleTests,
      options.testHarnesses,
    );
  }
  if (options.maxStatementChars === false) {
    rules["oracle/law-concise"] = "off";
  } else if (options.maxStatementChars !== undefined) {
    rules["oracle/law-concise"] = ["error", { maxChars: options.maxStatementChars }];
    rules["oracle/no-sibling-law-sprawl"] = [
      "error",
      { maxCombinedChars: Math.max(0, options.maxStatementChars - 50) },
    ];
  }
  if (options.features !== undefined) {
    const { root, workspaces } = options.features;
    rules["oracle/law-feature"] = [
      "error",
      root === undefined ? { workspaces } : { root, workspaces },
    ];
  }
  if (options.banFakeAttribution === false) {
    rules["oracle/no-fake-attribution"] = "off";
  }
  return rules;
}
