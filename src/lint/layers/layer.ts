import type { JsPlugin, OxlintOverride, RuleEntry } from "../oxlint-types.ts";

export type RuleTable = Readonly<Record<string, RuleEntry>>;

export type LintLayer = {
  readonly rules: RuleTable;
  readonly overrides: ReadonlyArray<OxlintOverride>;
  readonly jsPlugins: ReadonlyArray<JsPlugin>;
};
