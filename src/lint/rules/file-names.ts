import { basename } from "node:path";
import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { isLintedFile } from "./scope.ts";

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
  const stem = name.replace(SOURCE_EXTENSION, "");
  return JUNK_DRAWER_NAMES.has(stem.toLowerCase()) || PART_SPLIT.test(stem) ? stem : undefined;
}

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

export const noJunkDrawerFiles: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow generic grab-bag module names (types, helpers, utils, util, common, misc, shared, stuff) and numbered part splits outside tests, testkits, and declaration files; name each module after the concept or role it owns.",
    },
    schema: [],
  },
  create(context) {
    const stem = isLintedFile(context.filename) ? junkDrawerStem(context.filename) : undefined;
    if (stem === undefined) {
      return {};
    }
    return {
      Program() {
        context.report({
          loc: FILE_START,
          message: formatOxlintMessage(
            `"${basename(context.filename)}" names a grab bag, not the concept it owns.`,
            LINT_RULE_META["starship/no-junk-drawer-files"],
          ),
        });
      },
    };
  },
};
