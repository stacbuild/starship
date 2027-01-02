import { basename, dirname, extname, resolve } from "node:path";
import type { StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, matchGlob, matchGlobWithin } from "../../core/index.ts";
import { Array, Option, Schema, String } from "effect";
import {
  GUARDS_SCHEMA_PROPERTY,
  GuardsField,
  isAllowedWorkspacePath,
  withGuardNote,
} from "../guards.ts";
import { LINT_RULE_META } from "../meta.ts";
import { SPLIT_JSX_SECTIONS } from "../shell-meta.ts";
import { isProductionFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { functionName } from "./branches.ts";
import type { ComplexitySite } from "./cognitive.ts";
import { complexityOf, complexitySites, formatComplexitySites } from "./cognitive.ts";
import {
  cachedOptions,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

export const DEFAULT_SERVICE_MAX_COMPLEXITY = 8;

export const DEFAULT_UI_MAX_COMPLEXITY = 8;

const ThinShellBudgetOption = Schema.Struct({
  maxComplexity: Schema.Int,
  paths: Schema.Array(Schema.String),
});

const ThinShellOptions = Schema.Struct({
  ...ScopeFields,
  serviceMaxComplexity: Schema.optionalKey(Schema.Int),
  uiMaxComplexity: Schema.optionalKey(Schema.Int),
  budgets: ThinShellBudgetOption.pipe(Schema.Array, Schema.optionalKey),
  ...GuardsField,
});

type ThinShellOptions = typeof ThinShellOptions.Type;

type ShellCap = {
  readonly max: number;
  readonly label: string;
};

type Problem = {
  readonly line: number;
  readonly detail: string;
  readonly sites: ReadonlyArray<ComplexitySite>;
};

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ThinShellOptions));

function kindOf(options: ThinShellOptions, rel: string): StarshipKind | undefined {
  return owningWorkspace(options.workspaces, rel)?.kind;
}

function capOf(options: ThinShellOptions, rel: string): ShellCap | undefined {
  const budget =
    options.budgets === undefined
      ? undefined
      : Option.getOrUndefined(
          Array.findLast(options.budgets, ({ paths }) =>
            Array.some(paths, (path) => matchGlob(path, rel) || matchGlobWithin(path, rel)),
          ),
        );
  if (budget !== undefined) {
    return { max: budget.maxComplexity, label: "budget" };
  }
  switch (kindOf(options, rel)) {
    case "service":
      return {
        max: options.serviceMaxComplexity ?? DEFAULT_SERVICE_MAX_COMPLEXITY,
        label: "service cap",
      };
    case "ui":
      return { max: options.uiMaxComplexity ?? DEFAULT_UI_MAX_COMPLEXITY, label: "ui cap" };
    default:
      return undefined;
  }
}

const FALLBACK_NAMES: ReadonlySet<string> = new Set(["function", "callback", "method"]);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function decisionBaseName(name: string): string | undefined {
  const segment = String.includes(".")(name) ? (String.split(name, ".").at(-1) ?? "") : name;
  return IDENTIFIER.test(segment) && !FALLBACK_NAMES.has(segment) ? segment : undefined;
}

function rulesModule(rel: string): string {
  const name = `${basename(rel, extname(rel))}-rules.ts`;
  if (String.startsWith("src/")(rel)) {
    return `src/${name}`;
  }
  const at = Option.getOrElse(String.indexOf("/src/")(rel), () => -1);
  if (at !== -1) {
    return `${String.slice(0, at)(rel)}/src/${name}`;
  }
  const parent = dirname(rel);
  return parent === "." ? name : `${parent}/${name}`;
}

const BY_CONCERN = "in the package its concern names";

const IN_SHARED = "in a shared package, the only kind with oracles that browser code may import";

const KEEP_PRESENTATION =
  "Keep presentation formatting, UI copy, and visual tokens in the ui workspace";

function isBrowserUi(options: ThinShellOptions, rel: string): boolean {
  const workspace = owningWorkspace(options.workspaces, rel);
  return (
    workspace?.kind === "ui" &&
    !Array.some(workspace.uiServerPaths ?? [], (glob) =>
      matchGlobWithin(glob, packageRelative(workspace, rel)),
    )
  );
}

function decisionHome(options: ThinShellOptions, rel: string): string {
  const kind = kindOf(options, rel);
  if (kind === "service" || kind === "ui") {
    return BY_CONCERN;
  }
  const guard = options.guards === undefined ? undefined : owningWorkspace(options.guards, rel);
  const target = rulesModule(rel);
  return capOf(options, target) === undefined && isAllowedWorkspacePath(guard, target)
    ? `in ${target}`
    : "outside the thin-shell paths";
}

const JSX_FILE = /\.[jt]sx$/i;

const SPLIT_SECTIONS =
  "Split the conditional UI sections into focused subcomponents in the same file.";

const EXTRACT_VIEW_RULES = `Split conditional UI sections into focused subcomponents and name each predicate in a private helper in the same file. ${KEEP_PRESENTATION}: in private helpers of this file, or in a browser-only module outside ui.serverPaths. Extract only business and view-model state rules into a package where an oracle owns them: shared, or domain when only server code calls them.`;

const isSlot = (site: ComplexitySite): boolean => site.jsx === true;

function isUiJsx(
  rel: string,
  options: ThinShellOptions,
  sites: ReadonlyArray<ComplexitySite>,
): boolean {
  return kindOf(options, rel) === "ui" && (JSX_FILE.test(rel) || Array.some(sites, isSlot));
}

function decisionSentence(
  name: string,
  rel: string,
  options: ThinShellOptions,
  sites: ReadonlyArray<ComplexitySite>,
): ReadonlyArray<string> {
  if (isUiJsx(rel, options, sites)) {
    return [sites.length > 0 && Array.every(sites, isSlot) ? SPLIT_SECTIONS : EXTRACT_VIEW_RULES];
  }
  const base = decisionBaseName(name);
  if (base === undefined) {
    return [];
  }
  const simplify = `Simplify \`${base}\` or split a private helper in this file first.`;
  const decision = `a pure \`${base}Decision\``;
  return isBrowserUi(options, rel)
    ? [
        simplify,
        `${KEEP_PRESENTATION}. If a business or view-model state rule remains, move it into ${decision} ${IN_SHARED}.`,
      ]
    : [simplify, `If a rule remains, move it into ${decision} ${decisionHome(options, rel)}.`];
}

export const thinShell: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Cap the cognitive complexity of each function in the production files (not tests or testkits) of service and ui workspaces, and of any path a thinShell budget names. if, switch, loops, catch, and ?: add 1 plus their nesting depth; else, else if, each change of && or || operator, and labeled jumps add 1; nested functions score on their own, and a file's code outside functions scores as one unit.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          serviceMaxComplexity: { type: "integer" },
          uiMaxComplexity: { type: "integer" },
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
      options === undefined || !isProductionFile(file)
        ? undefined
        : repoRelative(options.root, file);
    const cap = options === undefined || rel === undefined ? undefined : capOf(options, rel);
    if (options === undefined || rel === undefined || cap === undefined) {
      return {};
    }
    const problemOf = (scope: AstNode, subject: string): Problem | undefined => {
      const sites = complexitySites(scope);
      const complexity = complexityOf(sites);
      const line = sites[0]?.line ?? 1;
      return complexity <= cap.max
        ? undefined
        : {
            line,
            sites,
            detail: `${subject} in ${rel} has cognitive complexity ${complexity}, over its thin-shell ${cap.label} of ${cap.max}. ${formatComplexitySites(sites)}`,
          };
    };
    const messageOf = (detail: string, sites: ReadonlyArray<ComplexitySite>): string =>
      withGuardNote(
        isUiJsx(rel, options, sites)
          ? `${detail} [${SPLIT_JSX_SECTIONS.safety}] ${SPLIT_JSX_SECTIONS.text} (run \`starship explain starship/thin-shell\`)`
          : formatOxlintMessage(detail, LINT_RULE_META["starship/thin-shell"]),
        "starship/thin-shell",
        options.guards,
        rel,
      );
    const check = (fn: AstNode): void => {
      const name = functionName(fn);
      const problem = problemOf(fn, `\`${name}\``);
      if (problem !== undefined) {
        const detail = Array.join(
          [problem.detail, ...decisionSentence(name, rel, options, problem.sites)],
          " ",
        );
        context.report({ node: fn, message: messageOf(detail, problem.sites) });
      }
    };
    return {
      Program(program) {
        const problem = problemOf(program, "Top-level code");
        if (problem !== undefined) {
          const at = { line: problem.line, column: 0 };
          context.report({
            loc: { start: at, end: at },
            message: messageOf(problem.detail, problem.sites),
          });
        }
      },
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
};
