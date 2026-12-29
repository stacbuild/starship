import { basename, resolve } from "node:path";
import { formatOxlintMessage } from "../../core/index.ts";
import { Schema, String } from "effect";
import { GUARDS_SCHEMA_PROPERTY, GuardsField, withGuardNote } from "../guards.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { cachedOptions, isLintedFile, repoRelative } from "./scope.ts";

const JunkDrawerOptions = Schema.Struct({
  root: Schema.optionalKey(Schema.String),
  ...GuardsField,
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(JunkDrawerOptions));

const JUNK_DRAWER_NAMES: ReadonlySet<string> = new Set([
  "types",
  "helper",
  "helpers",
  "util",
  "utils",
  "common",
  "misc",
  "shared",
  "stuff",
]);

const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/i;

const DECLARATION_FILE = /\.d\.[cm]?ts$/i;

const PART_SPLIT = /(?:^|[-_.])part[-_]?\d+$/i;

function junkDrawerStem(filename: string): string | undefined {
  const name = basename(filename);
  if (!SOURCE_EXTENSION.test(name) || DECLARATION_FILE.test(name) || isTestSupportFile(name)) {
    return undefined;
  }
  const stem = String.replace(SOURCE_EXTENSION, "")(name);
  return JUNK_DRAWER_NAMES.has(String.toLowerCase(stem)) || PART_SPLIT.test(stem)
    ? stem
    : undefined;
}

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

export const noJunkDrawerFiles: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow generic grab-bag module names (types, helpers, utils, util, common, misc, shared, stuff) and numbered part splits outside tests, testkits, and declaration files; name each module after the concept or role it owns.",
    },
    schema: [
      {
        type: "object",
        properties: { root: { type: "string" }, ...GUARDS_SCHEMA_PROPERTY },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const stem = isLintedFile(context.filename) ? junkDrawerStem(context.filename) : undefined;
    if (stem === undefined) {
      return {};
    }
    const options = optionsOf(context.options);
    const rel =
      options?.root === undefined
        ? undefined
        : repoRelative(options.root, resolve(context.filename));
    const message = formatOxlintMessage(
      `"${basename(context.filename)}" names a grab bag, not the concept it owns.`,
      LINT_RULE_META["starship/no-junk-drawer-files"],
    );
    return {
      Program() {
        context.report({
          loc: FILE_START,
          message:
            rel === undefined
              ? message
              : withGuardNote(message, "starship/no-junk-drawer-files", options?.guards, rel),
        });
      },
    };
  },
};
