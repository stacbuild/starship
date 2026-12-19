import { resolve } from "node:path";
import { formatOxlintMessage, packageNameOf } from "../../core/index.ts";
import { Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import { isTestFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  isRelativeSpecifier,
  owningWorkspace,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
  Selectors,
  selects,
} from "./scope.ts";

const ExternalBan = Schema.Struct({
  packages: Schema.Array(Schema.String),
  from: Selectors,
  allowTests: Schema.optionalKey(Schema.Boolean),
  why: Schema.String,
});

const ExternalImportsOptions = Schema.Struct({
  ...ScopeFields,
  bans: Schema.Array(ExternalBan),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ExternalImportsOptions));

const patternCache = new Map<string, RegExp>();

function packagePattern(pattern: string): RegExp {
  const cached = patternCache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  const body = pattern
    .split("*")
    .map((part) => part.replaceAll(/[.+?^${}()|[\]\\/]/g, String.raw`\$&`))
    .join(".*");
  const compiled = new RegExp(`^${body}$`);
  patternCache.set(pattern, compiled);
  return compiled;
}

export const externalImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban host-listed external packages (exact names or scope globs such as @scope/*) in workspaces a starship.config.ts selector picks by name or kind.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          bans: { type: "array", items: { type: "object" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel = options === undefined ? undefined : repoRelative(options.root, file);
    const current =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (options === undefined || current === undefined) {
      return {};
    }
    const inTest = isTestFile(file);
    const bans = options.bans.filter(
      (ban) =>
        !(ban.allowTests === true && inTest) &&
        ban.from.some((selector) => selects(selector, current)),
    );
    if (bans.length === 0) {
      return {};
    }
    return moduleSourceListeners((node, specifier) => {
      if (isRelativeSpecifier(specifier) || specifier.includes(":")) {
        return;
      }
      const name = packageNameOf(specifier);
      const ban = bans.find((candidate) =>
        candidate.packages.some((pattern) => packagePattern(pattern).test(name)),
      );
      if (ban !== undefined) {
        context.report({
          node,
          message: formatOxlintMessage(
            `${describeWorkspace(current)} must not import "${specifier}": ${ban.why}.`,
            LINT_RULE_META["starship/external-imports"],
          ),
        });
      }
    });
  },
};
