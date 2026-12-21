import { basename, dirname, extname, resolve } from "node:path";
import { formatOxlintMessage, matchGlob, matchGlobWithin } from "../../core/index.ts";
import { Schema } from "effect";
import {
  GUARDS_SCHEMA_PROPERTY,
  GuardsField,
  isAllowedWorkspacePath,
  withGuardNote,
} from "../guards.ts";
import type { WorkspaceGuard } from "../guards.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { branchSites, formatBranchSites, functionName } from "./branches.ts";
import { cachedOptions, isLintedFile, owningWorkspace, repoRelative } from "./scope.ts";

const ThinShellBudgetOption = Schema.Struct({
  maxBranches: Schema.Int,
  paths: Schema.Array(Schema.String),
});

const ThinShellOptions = Schema.Struct({
  root: Schema.String,
  budgets: Schema.Array(ThinShellBudgetOption),
  ...GuardsField,
});

type ThinShellBudgetOption = typeof ThinShellBudgetOption.Type;

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ThinShellOptions));

const budgetOf = (
  budgets: ReadonlyArray<ThinShellBudgetOption>,
  rel: string,
): ThinShellBudgetOption | undefined =>
  budgets.findLast((budget) =>
    budget.paths.some((path) => matchGlob(path, rel) || matchGlobWithin(path, rel)),
  );

const FALLBACK_NAMES: ReadonlySet<string> = new Set(["function", "callback", "method"]);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function decisionBaseName(name: string): string | undefined {
  const segment = name.includes(".") ? (name.split(".").at(-1) ?? "") : name;
  return IDENTIFIER.test(segment) && !FALLBACK_NAMES.has(segment) ? segment : undefined;
}

function rulesModule(rel: string): string {
  const name = `${basename(rel, extname(rel))}-rules.ts`;
  if (rel.startsWith("src/")) {
    return `src/${name}`;
  }
  const at = rel.indexOf("/src/");
  if (at !== -1) {
    return `${rel.slice(0, at)}/src/${name}`;
  }
  const parent = dirname(rel);
  return parent === "." ? name : `${parent}/${name}`;
}

function decisionSentence(
  name: string,
  rel: string,
  budgets: ReadonlyArray<ThinShellBudgetOption>,
  guard: WorkspaceGuard | undefined,
): ReadonlyArray<string> {
  const base = decisionBaseName(name);
  if (base === undefined) {
    return [];
  }
  const target = rulesModule(rel);
  const where =
    budgetOf(budgets, target) === undefined && isAllowedWorkspacePath(guard, target)
      ? `in ${target}`
      : "outside the thin-shell paths";
  return [`Move them into a pure \`${base}Decision\` ${where}.`];
}

export const thinShell: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep each function in a production file (not a test or testkit) under a thinShell budget path within its branch-point budget: if, ?:, a switch case with a test, loops, && and || each count, and nested functions count on their own.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          budgets: { type: "array", items: { type: "object" } },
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
    const guard = options.guards === undefined ? undefined : owningWorkspace(options.guards, rel);
    const check = (fn: AstNode): void => {
      const sites = branchSites(fn);
      if (sites.length <= budget.maxBranches) {
        return;
      }
      const name = functionName(fn);
      const detail = [
        `\`${name}\` in ${rel} has ${sites.length} branch points, over its ${budget.maxBranches}-branch thin-shell budget.`,
        formatBranchSites(sites),
        ...decisionSentence(name, rel, options.budgets, guard),
      ].join(" ");
      context.report({
        node: fn,
        message: withGuardNote(
          formatOxlintMessage(detail, LINT_RULE_META["starship/thin-shell"]),
          "starship/thin-shell",
          options.guards,
          rel,
        ),
      });
    };
    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
};
