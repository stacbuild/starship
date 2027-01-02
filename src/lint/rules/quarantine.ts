import { resolve } from "node:path";
import { formatOxlintMessage, matchGlobWithin } from "../../core/index.ts";
import { Array, Result, Schema, String } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import { ResolvablePackage, resolveModuleFiles } from "./resolve.ts";
import { cachedOptions, isLintedFile, repoRelative } from "./scope.ts";

const QuarantineOptions = Schema.Struct({
  root: Schema.String,
  paths: Schema.Array(Schema.String),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(QuarantineOptions));

type PathMatcher = (rel: string) => boolean;

const LITERAL_BRACKET = /[[\]{}]/;

const matcherCache = new Map<string, ReadonlyArray<PathMatcher>>();

function pathMatchers(paths: ReadonlyArray<string>): ReadonlyArray<PathMatcher> {
  const key = Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(paths),
  );
  const cached = matcherCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const matchers = Array.flatMap(paths, (pattern): ReadonlyArray<PathMatcher> => {
    const normalized = String.replace(
      /\/+$/,
      "",
    )(String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(pattern)));
    if (normalized.length === 0 || normalized === ".") {
      return [];
    }
    const globs = [new Bun.Glob(normalized), new Bun.Glob(`${normalized}/**`)];
    return [
      (rel) => Array.some(globs, (glob) => glob.match(rel)),
      ...(LITERAL_BRACKET.test(normalized)
        ? [(rel: string): boolean => matchGlobWithin(normalized, rel)]
        : []),
    ];
  });
  matcherCache.set(key, matchers);
  return matchers;
}

export function clearQuarantineCache(): void {
  matcherCache.clear();
}

export const noQuarantinedImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Block imports of paths marked `quarantine: true` in sunsets.yaml so temporary workarounds cannot spread.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          paths: { type: "array", items: { type: "string" } },
          packages: { type: "array", items: { type: "object" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const matchers = pathMatchers(options?.paths ?? []);
    if (options === undefined || matchers.length === 0) {
      return {};
    }
    const quarantined = (rel: string | undefined): boolean =>
      rel !== undefined && Array.some(matchers, (matches) => matches(rel));
    const current = resolve(context.filename);
    if (quarantined(repoRelative(options.root, current))) {
      return {};
    }
    const packages = options.packages ?? [];
    return moduleSourceListeners((node, specifier) => {
      for (const file of resolveModuleFiles(current, specifier, packages, options.root)) {
        const rel = repoRelative(options.root, file);
        if (rel !== undefined && quarantined(rel)) {
          context.report({
            node,
            message: formatOxlintMessage(
              `Import "${specifier}" targets quarantined sunset path "${rel}".`,
              LINT_RULE_META["starship/no-quarantined-imports"],
            ),
          });
          return;
        }
      }
    });
  },
};
