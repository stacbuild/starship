export type RuleLevel = "off" | "warn" | "error" | "allow" | "deny" | 0 | 1 | 2;

export type RuleOptionValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<RuleOptionValue>
  | { readonly [key: string]: RuleOptionValue };

export type RuleEntry = RuleLevel | readonly [RuleLevel, ...ReadonlyArray<RuleOptionValue>];

export type JsPlugin = {
  readonly name: string;
  readonly specifier: string;
};

export type OxlintOverride = {
  readonly files: ReadonlyArray<string>;
  readonly excludeFiles?: ReadonlyArray<string>;
  readonly rules?: Readonly<Record<string, RuleEntry>>;
  readonly plugins?: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, boolean>>;
};

export type OxlintConfig = {
  readonly categories?: Readonly<Record<string, RuleLevel>>;
  readonly env?: Readonly<Record<string, boolean>>;
  readonly ignorePatterns?: ReadonlyArray<string>;
  readonly jsPlugins?: ReadonlyArray<string | JsPlugin>;
  readonly options?: Readonly<Record<string, string | boolean | number>>;
  readonly overrides?: ReadonlyArray<OxlintOverride>;
  readonly plugins?: ReadonlyArray<string>;
  readonly rules?: Readonly<Record<string, RuleEntry>>;
};
