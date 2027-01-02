import { Array, Function, Record, Result } from "effect";
import type { Schema } from "effect";
import type { OxlintOverrideConfig, RuleSelector } from "../core/index.ts";
import type { OxlintOverride, RuleEntry, RuleLevel, RuleOptionValue } from "./oxlint-types.ts";

type RuleOptionObject = { readonly [key: string]: RuleOptionValue };

export type RuleScope = {
  readonly root: string;
  readonly workspaces: ReadonlyArray<RuleOptionObject>;
};

type MutableOxlintOverride = {
  files: OxlintOverride["files"];
  rules?: NonNullable<OxlintOverride["rules"]>;
  plugins?: NonNullable<OxlintOverride["plugins"]>;
  env?: NonNullable<OxlintOverride["env"]>;
};

export function definedFields(
  fields: Readonly<Record<string, RuleOptionValue | undefined>>,
): RuleOptionObject {
  return Record.fromEntries(
    Array.filter(
      Record.toEntries(fields),
      (entry): entry is [string, RuleOptionValue] => entry[1] !== undefined,
    ),
  );
}

export function selectorOption(selector: RuleSelector): RuleOptionValue {
  return typeof selector === "string" ? selector : { kind: [...selector.kind] };
}

export function levelOf(entry: RuleEntry): RuleLevel {
  return typeof entry === "object" ? entry[0] : entry;
}

export function isOffLevel(level: RuleLevel): boolean {
  return level === "off" || level === "allow" || level === 0;
}

function isOptionObject(value: RuleOptionValue | undefined): value is RuleOptionObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withRuleScope(entry: RuleEntry, scope: RuleScope): RuleEntry {
  if (typeof entry !== "object") {
    return isOffLevel(entry) ? entry : [entry, scope];
  }
  const [level, first, ...rest] = entry;
  if (isOffLevel(level)) {
    return entry;
  }
  return [level, isOptionObject(first) ? { ...first, ...scope } : scope, ...rest];
}

export const mergeRuleEntry: {
  (override: RuleEntry, scope?: RuleScope): (existing: RuleEntry | undefined) => RuleEntry;
  (existing: RuleEntry | undefined, override: RuleEntry, scope?: RuleScope): RuleEntry;
} = Function.dual(
  (args) =>
    args.length >= 3 ||
    (args.length === 2 &&
      (typeof args[1] === "string" || typeof args[1] === "number" || Array.isArray(args[1]))),
  (existing: RuleEntry | undefined, override: RuleEntry, scope?: RuleScope): RuleEntry => {
    const effective: RuleEntry =
      typeof override === "object" && override.length === 1 ? override[0] : override;
    if (typeof effective !== "object") {
      if (isOffLevel(effective)) {
        return effective;
      }
      if (typeof existing === "object") {
        const [, ...existingOptions] = existing;
        if (existingOptions.length > 0) {
          return [effective, ...existingOptions];
        }
      }
      return scope !== undefined ? withRuleScope(effective, scope) : effective;
    }
    const [level, first, ...rest] = effective;
    if (isOffLevel(level)) {
      return effective;
    }
    if (typeof existing === "object" && isOptionObject(first) && isOptionObject(existing[1])) {
      const merged: RuleOptionObject =
        scope !== undefined ? { ...existing[1], ...first, ...scope } : { ...existing[1], ...first };
      return [level, merged, ...rest];
    }
    return scope !== undefined ? withRuleScope(effective, scope) : effective;
  },
);

function isRuleLevel(value: unknown): value is RuleLevel {
  return (
    value === "off" ||
    value === "warn" ||
    value === "error" ||
    value === "allow" ||
    value === "deny" ||
    value === 0 ||
    value === 1 ||
    value === 2
  );
}

function isRuleOptionValue(value: unknown): value is RuleOptionValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return Array.every(value, isRuleOptionValue);
  }
  if (typeof value === "object") {
    return Array.every(Record.values(value), isRuleOptionValue);
  }
  return false;
}

function decodeRuleEntry(value: unknown): RuleEntry | undefined {
  if (isRuleLevel(value)) {
    return value;
  }
  if (Array.isArray(value) && value.length > 0 && isRuleLevel(value[0])) {
    const rest = value.slice(1);
    if (Array.every(rest, isRuleOptionValue)) {
      return [value[0], ...rest];
    }
  }
  return undefined;
}

export const decodeOxlintRules: {
  (
    context?: string,
  ): (
    rawRules: Readonly<Record<string, Schema.Json>>,
  ) => Result.Result<Readonly<Record<string, RuleEntry>>, string>;
  (
    rawRules: Readonly<Record<string, Schema.Json>>,
    context?: string,
  ): Result.Result<Readonly<Record<string, RuleEntry>>, string>;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null,
  (
    rawRules: Readonly<Record<string, Schema.Json>>,
    context: string = "Starship.oxlint rules",
  ): Result.Result<Readonly<Record<string, RuleEntry>>, string> => {
    const rules: Record<string, RuleEntry> = {};
    for (const [name, raw] of Record.toEntries(rawRules)) {
      const entry = decodeRuleEntry(raw);
      if (entry === undefined) {
        return Result.fail(
          `${context}["${name}"] must be a valid Oxlint severity ("off", "warn", "error", "allow", "deny", 0, 1, 2) or [severity, ...options]`,
        );
      }
      rules[name] = entry;
    }
    return Result.succeed(rules);
  },
);

export function decodeOxlintOverrides(
  overrides: ReadonlyArray<OxlintOverrideConfig>,
): Result.Result<ReadonlyArray<OxlintOverride>, string> {
  const out: Array<OxlintOverride> = [];
  for (let i = 0; i < overrides.length; i++) {
    const override = overrides[i];
    if (override === undefined) {
      continue;
    }
    const entry: MutableOxlintOverride = {
      files: override.files,
    };
    if (override.rules !== undefined) {
      const decoded = decodeOxlintRules(override.rules, `Starship.oxlint overrides[${i}].rules`);
      if (Result.isFailure(decoded)) {
        return Result.fail(decoded.failure);
      }
      entry.rules = decoded.success;
    }
    if (override.plugins !== undefined) {
      entry.plugins = override.plugins;
    }
    if (override.env !== undefined) {
      entry.env = override.env;
    }
    out.push(entry);
  }
  return Result.succeed(out);
}
