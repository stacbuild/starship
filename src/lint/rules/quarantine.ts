import { resolve } from "node:path";
import { formatOxlintMessage } from "../../core/index.ts";
import { Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import { resolveModuleFiles } from "./resolve.ts";
import { cachedOptions, isLintedFile, repoRelative } from "./scope.ts";

const QuarantinedPackage = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  exports: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  main: Schema.optionalKey(Schema.String),
});

const QuarantineOptions = Schema.Struct({
  root: Schema.String,
  paths: Schema.Array(Schema.String),
  packages: Schema.optionalKey(Schema.Array(QuarantinedPackage)),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(QuarantineOptions));

const globCache = new Map<string, ReadonlyArray<Bun.Glob>>();

function pathGlobs(paths: ReadonlyArray<string>): ReadonlyArray<Bun.Glob> {
  const key = JSON.stringify(paths);
  const cached = globCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const globs = paths.flatMap((pattern) => {
    const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
    return normalized.length === 0 || normalized === "."
      ? []
      : [new Bun.Glob(normalized), new Bun.Glob(`${normalized}/**`)];
  });
  globCache.set(key, globs);
  return globs;
}

export function clearQuarantineCache(): void {
  globCache.clear();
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
    const globs = pathGlobs(options?.paths ?? []);
    if (options === undefined || globs.length === 0) {
      return {};
    }
    const quarantined = (rel: string | undefined): boolean =>
      rel !== undefined && globs.some((glob) => glob.match(rel));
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
