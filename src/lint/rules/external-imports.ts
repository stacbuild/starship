import { resolve } from "node:path";
import { formatOxlintMessage, matchPackagePattern } from "../../core/index.ts";
import { Array, Option, Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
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

const BanException = Schema.Struct({
  packages: Schema.Array(Schema.String),
  from: Selectors,
});

const ExternalBan = Schema.Struct({
  packages: Schema.Array(Schema.String),
  from: Selectors,
  allowTests: Schema.optionalKey(Schema.Boolean),
  why: Schema.String,
  except: BanException.pipe(Schema.Array, Schema.optionalKey),
});

type ExternalBan = typeof ExternalBan.Type;

const ExternalImportsOptions = Schema.Struct({
  ...ScopeFields,
  bans: Schema.Array(ExternalBan),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ExternalImportsOptions));

export const externalImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban UI and HTTP server frameworks in domain, vendor, platform, and shared workspaces, and host-listed external packages (exact names, scope globs such as @scope/*, or modules such as node:* and bun:test) in workspaces a starship.config.ts selector picks by name or kind.",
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
    const inTest = isTestSupportFile(file);
    const picks = ({ from }: Pick<ExternalBan, "from">): boolean =>
      Array.some(from, (selector) => selects(selector, current));
    const bans = Array.flatMap(options.bans, (ban) =>
      (ban.allowTests === true && inTest) || !picks(ban)
        ? []
        : [
            {
              why: ban.why,
              packages: ban.packages,
              allowed: Array.flatMap(ban.except ?? [], (exception) =>
                picks(exception) ? exception.packages : [],
              ),
            },
          ],
    );
    if (bans.length === 0) {
      return {};
    }
    return moduleSourceListeners((node, specifier) => {
      if (isRelativeSpecifier(specifier)) {
        return;
      }
      const names = (patterns: ReadonlyArray<string>): boolean =>
        Array.some(patterns, (pattern) => matchPackagePattern(pattern, specifier));
      const ban = Option.getOrUndefined(
        Array.findFirst(bans, ({ packages, allowed }) => names(packages) && !names(allowed)),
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
