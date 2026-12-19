export type {
  ExternalImportBan,
  ImportWaiverOption,
  JsPluginDescriptor,
  StarshipOxlintOptions,
  ToOxlintOptions,
} from "./config.ts";
export {
  createStarshipOxlintConfig,
  DEFAULT_DETERMINISTIC_KINDS,
  EFFECT_PLUGIN_NAME,
  EFFECT_TEST_BLOCKS,
  KIND_AWARE_RULES,
  ORACLE_PLUGIN_NAME,
  STARSHIP_PLUGIN_NAME,
  STARSHIP_PLUGIN_SPECIFIER,
  toOxlintConfig,
} from "./config.ts";
export { LINT_RULE_META, type LintRuleId, PRESET_RULE_META } from "./meta.ts";
export type { OxlintConfig, OxlintOverride, RuleEntry, RuleLevel } from "./oxlint-types.ts";
export type { StarshipLintPlugin } from "./plugin.ts";
export { clearQuarantineCache, starshipPlugin } from "./plugin.ts";
export { clearScopeCaches } from "./rules/scope.ts";
export {
  bunVersionProblem,
  doctorArgsOf,
  doctorProblems,
  hasExplicitConfig,
  LINT_FLAGS,
  lintTargetsOf,
  listFilesArgsOf,
  MIN_BUN_VERSION,
  resolveOxlintConfigPath,
  runnableTestFiles,
  runStarshipLint,
  unlintedTestProblems,
  withResolvedConfig,
} from "./runner.ts";
export { isTestFile, TEST_FILES, TEST_FILES_GLOB } from "./test-files.ts";
export { discoverLintWorkspaces, type LintWorkspace } from "./workspaces.ts";
