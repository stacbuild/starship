import { resolve } from "node:path";
import { evaluateAllowedPath, formatOxlintMessage } from "../../core/index.ts";
import { Schema } from "effect";
import { isTestSupportFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import {
  cachedOptions,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
} from "./scope.ts";

const LaidOutWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  allowedPaths: Schema.String.pipe(Schema.Array, Schema.optionalKey),
});

const AllowedPathsOptions = Schema.Struct({
  root: Schema.String,
  workspaces: Schema.Array(LaidOutWorkspace),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(AllowedPathsOptions));

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

export const allowedPaths: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep every linted file of a workspace that declares allowedPaths in starship.config.ts under one of those paths, test files and testkits aside, through @stacbuild/starship/core's evaluateAllowedPath.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          workspaces: { type: "array", items: { type: "object" } },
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
    const found =
      current === undefined || rel === undefined
        ? undefined
        : evaluateAllowedPath(current, {
            fileRelative: packageRelative(current, rel),
            isTest: isTestSupportFile(file),
          });
    if (found === undefined) {
      return {};
    }
    return {
      Program() {
        context.report({ loc: FILE_START, message: formatOxlintMessage(found.detail, found.meta) });
      },
    };
  },
};
