import { resolve } from "node:path";
import type { RuleMeta, StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, matchGlob, matchGlobWithin } from "../../core/index.ts";
import { Array, Option, Schema } from "effect";
import { GUARDS_SCHEMA_PROPERTY, GuardsField, withGuardNote } from "../guards.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { codeLineNumbers } from "./code-lines.ts";
import { anatomyDiagnosis, fileAnatomy } from "./file-anatomy.ts";
import { cachedOptions, isLintedFile, owningWorkspace, repoRelative } from "./scope.ts";

const FileBudgetOption = Schema.Struct({
  max: Schema.Int,
  paths: Schema.Array(Schema.String),
});

const FileSizeOptions = Schema.Struct({
  root: Schema.String,
  budgets: Schema.Array(FileBudgetOption),
  io: Schema.optionalKey(
    Schema.Struct({ db: Schema.Array(Schema.String), http: Schema.Array(Schema.String) }),
  ),
  ...GuardsField,
});

type FileBudgetOption = typeof FileBudgetOption.Type;

const optionsOf = cachedOptions(Schema.decodeUnknownOption(FileSizeOptions));

const META = LINT_RULE_META["starship/file-size"];

type Way = RuleMeta["ways"][number];

const SPLIT_BY_CONCEPT: Way = {
  safety: "care",
  text: "Split the module along its domain nouns, one concept or Context.Service per file, named after what it owns.",
};

function wayFor(kind: StarshipKind | undefined): Way {
  switch (kind) {
    case "domain":
    case "vendor":
      return META.ways[0];
    case "service":
      return {
        safety: "care",
        text: "Split runtime wiring, ports, and route or job handlers into focused modules (for example src/runtime/*, src/ports.ts, src/handlers/*), and move pure decisions into a domain, vendor, or shared package.",
      };
    case "ui":
      return {
        safety: "care",
        text: "Split into focused components or hooks, and move pure state, formatting, or query-plan logic into a shared package where an oracle can own it.",
      };
    default:
      return SPLIT_BY_CONCEPT;
  }
}

const budgetOf = (
  budgets: ReadonlyArray<FileBudgetOption>,
  rel: string,
): FileBudgetOption | undefined =>
  Option.getOrUndefined(
    Array.findLast(budgets, (budget) =>
      Array.some(budget.paths, (path) => matchGlob(path, rel) || matchGlobWithin(path, rel)),
    ),
  );

export const fileSize: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep each production file (not a test or testkit) within the line budget the fileSize pack in starship.config.ts gives its path, counting lines that hold code (blank and comment-only lines do not count); the last budget whose paths match the file wins.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          budgets: { type: "array", items: { type: "object" } },
          io: { type: "object" },
          ...GUARDS_SCHEMA_PROPERTY,
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel =
      options === undefined || isTestSupportFile(file)
        ? undefined
        : repoRelative(options.root, file);
    const budget =
      options === undefined || rel === undefined ? undefined : budgetOf(options.budgets, rel);
    if (options === undefined || rel === undefined || budget === undefined) {
      return {};
    }
    return {
      Program(program) {
        const code = codeLineNumbers(
          context.sourceCode.getText(),
          context.sourceCode.getAllComments(),
        );
        const first = code[budget.max];
        if (first === undefined) {
          return;
        }
        const guard =
          options.guards === undefined ? undefined : owningWorkspace(options.guards, rel);
        const diagnosis = anatomyDiagnosis(fileAnatomy(program, options.io), rel, guard);
        const detail = `${rel} has ${code.length} lines of code, over its ${budget.max}-line budget.`;
        context.report({
          loc: { start: { line: first, column: 0 }, end: { line: first, column: 1 } },
          message: withGuardNote(
            formatOxlintMessage(diagnosis === undefined ? detail : `${detail} ${diagnosis}`, {
              ...META,
              ways: [wayFor(guard?.kind)],
            }),
            "starship/file-size",
            options.guards,
            rel,
          ),
        });
      },
    };
  },
};
