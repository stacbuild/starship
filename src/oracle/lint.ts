import { fileURLToPath } from "node:url";
import type { OracleTestKind } from "./plugin.ts";

export type { OracleFixSafety, OracleFixWay, OracleRuleId, OracleRuleMeta } from "./meta.ts";
export { formatOracleMessage, ORACLE_RULE_META, oracleMessage } from "./meta.ts";
export type { OracleTestKind } from "./plugin.ts";
export {
  DEFAULT_ORACLE_ONLY_KINDS,
  DEFAULT_ORACLE_OR_SMOKE_KINDS,
  DEFAULT_TEST_HARNESSES,
} from "./plugin.ts";

export type OracleJsPluginDescriptor = {
  readonly name: string;
  readonly specifier: string;
};

export type OracleWorkspaceOption = {
  readonly name: string;
  readonly dir: string;
  readonly kind: OracleTestKind;
};

export type RequireOracleTestsOptions = {
  readonly root?: string;
  readonly workspaces?: ReadonlyArray<OracleWorkspaceOption>;
  readonly oracleOnlyKinds?: ReadonlyArray<OracleTestKind>;
  readonly oracleOrSmokeKinds?: ReadonlyArray<OracleTestKind>;
  readonly frozen?: ReadonlyArray<string>;
};

export type OracleLintOptions = {
  readonly requireOracleTests?: RequireOracleTestsOptions;
  readonly envPrefix?: string;
  readonly testHarnesses?: ReadonlyArray<string>;
  readonly maxStatementChars?: number;
  readonly banFakeAttribution?: boolean;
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
  "oracle/require-oracle-tests": "off",
  "oracle/law-concise": "off",
  "oracle/no-fake-attribution": "off",
  "no-unused-expressions": ["error", { allowShortCircuit: true }],
} as const;

export function createOracleJsPlugin(): OracleJsPluginDescriptor {
  return { name: ORACLE_PLUGIN_NAME, specifier: ORACLE_PLUGIN_SPECIFIER };
}

type MutableRequireOracleTestsOption = {
  frozen: ReadonlyArray<string>;
  root?: string;
  workspaces?: ReadonlyArray<OracleWorkspaceOption>;
  oracleOnlyKinds?: ReadonlyArray<OracleTestKind>;
  oracleOrSmokeKinds?: ReadonlyArray<OracleTestKind>;
  harnesses?: ReadonlyArray<string>;
};

function requireOracleTestsEntry(
  options: RequireOracleTestsOptions,
  harnesses: ReadonlyArray<string> | undefined,
): OracleRuleEntry {
  const option: MutableRequireOracleTestsOption = { frozen: [...(options.frozen ?? [])] };
  if (options.root !== undefined) {
    option.root = options.root;
  }
  if (options.workspaces !== undefined) {
    option.workspaces = [...options.workspaces];
  }
  if (options.oracleOnlyKinds !== undefined) {
    option.oracleOnlyKinds = [...options.oracleOnlyKinds];
  }
  if (options.oracleOrSmokeKinds !== undefined) {
    option.oracleOrSmokeKinds = [...options.oracleOrSmokeKinds];
  }
  if (harnesses !== undefined) {
    option.harnesses = [...harnesses];
  }
  return ["error", option];
}

export type OracleRules = Record<keyof typeof ORACLE_RULES, OracleRuleEntry>;

export function oracleRules(options: OracleLintOptions = {}): Readonly<OracleRules> {
  const rules: OracleRules = { ...ORACLE_RULES };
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
  if (options.maxStatementChars !== undefined) {
    rules["oracle/law-concise"] = ["error", { maxChars: options.maxStatementChars }];
  }
  if (options.banFakeAttribution === true) {
    rules["oracle/no-fake-attribution"] = "error";
  }
  return rules;
}
