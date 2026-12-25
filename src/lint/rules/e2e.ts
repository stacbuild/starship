import { dirname, resolve } from "node:path";
import type { RuleMeta } from "../../core/index.ts";
import {
  formatOxlintMessage,
  matchModulePattern,
  matchPackagePattern,
  packageNameOf,
} from "../../core/index.ts";
import { Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import {
  memberAccess,
  memberName,
  moduleSourceListeners,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "./ast.ts";
import { childNodes, FUNCTION_TYPES, isAstNode } from "./branches.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  isRelativeSpecifier,
  owningWorkspace,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const RUN_ONCE: ReadonlyMap<string, number> = new Map([
  ["retries", 0],
  ["retry", 0],
  ["repeats", 0],
  ["repeatEach", 1],
]);

const SLEEP_MODULES: ReadonlySet<string> = new Set(["timers/promises", "node:timers/promises"]);

const EFFECT_SLEEPS: ReadonlySet<string> = new Set(["sleep", "delay"]);

const EFFECT_MODULE = "effect/Effect";

const SLEEP_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Bun", new Set(["sleep", "sleepSync"])],
  ["Effect", EFFECT_SLEEPS],
]);

const TIMER_HOLDERS: ReadonlySet<string> = new Set(["globalThis", "window", "self", "global"]);

const INTERNAL_KINDS: ReadonlySet<string> = new Set(["domain", "vendor", "service", "ui"]);

const PLAYWRIGHT_PACKAGES: ReadonlyArray<string> = ["playwright", "@playwright/*"];

export const E2E_NO_PLAYWRIGHT_META: RuleMeta = {
  id: "starship/e2e-no-playwright",
  why: "Starship standardizes E2E tests on `e2e` (e2e.com) with the `@e2e-dev/web` engine; a Playwright import brings a second runner whose config, retries, and reports the `e2e run` gate never sees.",
  ways: [
    {
      safety: "care",
      text: 'Import `expect` from "e2e" and `test` from "@e2e-dev/web", or from a `test.extend` fixture built on it.',
    },
    {
      safety: "care",
      text: "Move playwright.config.ts settings to e2e.config.ts (`satisfies E2EConfig`, `retries: 0`), run the tests with `e2e run`, and remove the Playwright packages from package.json.",
    },
  ],
  example: {
    finding: 'import { expect, test } from "@playwright/test"',
    fixed: 'import { expect } from "e2e"; import { test } from "@e2e-dev/web"',
  },
};

const E2eImportOptions = Schema.Struct({
  ...ScopeFields,
  e2eWorkspaces: Schema.Array(Schema.String),
  databasePackage: Schema.optionalKey(Schema.String),
  allowImports: Schema.optionalKey(Schema.Array(Schema.String)),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(E2eImportOptions));

function isLiteral(node: AstNode | null | undefined, expected: number): boolean {
  const value = unwrapTypeWrappers(node);
  return value?.type === "Literal" && value.value === expected;
}

export const e2eNoRetries: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow retries in E2E workspaces: any retries, retry, or repeats object property whose value is not the literal 0, or repeatEach property whose value is not the literal 1, in e2e.config.ts, test.describe.configure, test.use, or anywhere else.",
    },
    schema: [],
  },
  create(context) {
    return {
      Property(node) {
        const key = node.computed === true ? undefined : propertyName(node.key);
        const once = key === undefined ? undefined : RUN_ONCE.get(key);
        if (
          node.parent?.type === "ObjectExpression" &&
          once !== undefined &&
          !isLiteral(
            node.value !== null && typeof node.value === "object" ? node.value : undefined,
            once,
          )
        ) {
          context.report({
            node,
            message: formatOxlintMessage(
              `E2E tests run once: \`${key}\` must be ${once}.`,
              LINT_RULE_META["starship/e2e-no-retries"],
            ),
          });
        }
      },
    };
  },
};

function isTimerCall(node: AstNode): boolean {
  if (node.type !== "CallExpression") {
    return false;
  }
  const callee = unwrapTypeWrappers(node.callee);
  if (callee?.type === "Identifier") {
    return callee.name === "setTimeout";
  }
  const member = memberAccess(callee);
  return member !== undefined && TIMER_HOLDERS.has(member.obj) && member.prop === "setTimeout";
}

function armsTimer(node: AstNode): boolean {
  return (
    isTimerCall(node) ||
    childNodes(node).some((child) => !FUNCTION_TYPES.has(child.type) && armsTimer(child))
  );
}

function isSleepPromise(node: AstNode): boolean {
  const callee = unwrapTypeWrappers(node.callee);
  const [executor] = node.arguments ?? [];
  const body = executor?.body;
  return (
    callee?.type === "Identifier" &&
    callee.name === "Promise" &&
    executor !== null &&
    executor !== undefined &&
    FUNCTION_TYPES.has(executor.type) &&
    isAstNode(body) &&
    armsTimer(body)
  );
}

type NamedImport = {
  readonly local: string;
  readonly imported: string;
};

function namedImports(program: AstNode, module: string): ReadonlyArray<NamedImport> {
  return childNodes(program).flatMap((statement) =>
    statement.type === "ImportDeclaration" &&
    statement.importKind !== "type" &&
    stringLiteralValue(statement.source) === module
      ? (statement.specifiers ?? []).flatMap((specifier): ReadonlyArray<NamedImport> => {
          const imported =
            specifier?.type === "ImportSpecifier" && specifier.importKind !== "type"
              ? propertyName(specifier.imported)
              : undefined;
          const local = specifier?.local?.name;
          return imported === undefined || local === undefined ? [] : [{ local, imported }];
        })
      : [],
  );
}

export const e2eNoBlindSleeps: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow blind sleeps in E2E workspaces: *.waitForTimeout(), Bun.sleep, Bun.sleepSync, Effect.sleep and Effect.delay (also as named imports from effect/Effect), timers/promises, and new Promise((r) => setTimeout(r, n)). expect.poll, toPass, locator.waitFor(), and AbortSignal.timeout stay legal.",
    },
    schema: [],
  },
  create(context) {
    const report = (node: AstNode, what: string): void => {
      context.report({
        node,
        message: formatOxlintMessage(
          `E2E tests wait for a condition, never for time (\`${what}\`).`,
          LINT_RULE_META["starship/e2e-no-blind-sleeps"],
        ),
      });
    };
    const effectSleeps = new Map<string, string>();
    return {
      ...moduleSourceListeners((node, specifier) => {
        if (SLEEP_MODULES.has(specifier)) {
          report(node, specifier);
        }
      }),
      Program(node) {
        for (const { local, imported } of namedImports(node, EFFECT_MODULE)) {
          if (EFFECT_SLEEPS.has(imported)) {
            effectSleeps.set(local, imported);
          }
        }
      },
      CallExpression(node) {
        const callee = unwrapTypeWrappers(node.callee);
        const imported =
          callee?.type === "Identifier" ? effectSleeps.get(callee.name ?? "") : undefined;
        if (imported !== undefined) {
          report(node, `${imported} from ${EFFECT_MODULE}`);
        }
      },
      MemberExpression(node) {
        const member = memberAccess(node);
        const name = memberName(node);
        if (name === "waitForTimeout") {
          report(node, "waitForTimeout");
        } else if (member !== undefined && SLEEP_MEMBERS.get(member.obj)?.has(member.prop)) {
          report(node, `${member.obj}.${member.prop}`);
        }
      },
      NewExpression(node) {
        if (isSleepPromise(node)) {
          report(node, "new Promise with setTimeout");
        }
      },
    };
  },
};

export const e2eNoInternalImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep E2E workspaces black-box: no imports of domain, vendor, service, or ui workspaces, no database package import outside the e2e pack's allowImports, and no relative import that leaves the E2E workspace.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          e2eWorkspaces: { type: "array", items: { type: "string" } },
          databasePackage: { type: "string" },
          allowImports: { type: "array", items: { type: "string" } },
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
    if (!options.e2eWorkspaces.includes(current.name)) {
      return {};
    }
    const allowed = (specifier: string): boolean =>
      (options.allowImports ?? []).some((pattern) => matchModulePattern(pattern, specifier));
    const problemOf = (specifier: string): string | undefined => {
      if (isRelativeSpecifier(specifier)) {
        const target = repoRelative(options.root, resolve(dirname(file), specifier));
        return target !== undefined && owningWorkspace(options.workspaces, target) === current
          ? undefined
          : `"${specifier}" leaves the E2E workspace ${current.name}`;
      }
      if (allowed(specifier)) {
        return undefined;
      }
      const name = packageNameOf(specifier);
      const target = options.workspaces.find((workspace) => workspace.name === name);
      if (target !== undefined && INTERNAL_KINDS.has(target.kind)) {
        return `"${specifier}" reaches into ${describeWorkspace(target)}`;
      }
      return options.databasePackage !== undefined &&
        matchPackagePattern(options.databasePackage, specifier)
        ? `"${specifier}" opens the database package outside the e2e pack's allowImports`
        : undefined;
    };
    return moduleSourceListeners((node, specifier) => {
      const problem = problemOf(specifier);
      if (problem !== undefined) {
        context.report({
          node,
          message: formatOxlintMessage(
            `${rel} is an E2E file: ${problem}.`,
            LINT_RULE_META["starship/e2e-no-internal-imports"],
          ),
        });
      }
    });
  },
};

export const e2eNoPlaywright: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Playwright in E2E workspaces: no value or type import, re-export, require(), or dynamic import() of playwright, @playwright/test, or any @playwright/* package. E2E tests use e2e and @e2e-dev/web.",
    },
    schema: [],
  },
  create(context) {
    return moduleSourceListeners((node, specifier) => {
      if (PLAYWRIGHT_PACKAGES.some((pattern) => matchPackagePattern(pattern, specifier))) {
        context.report({
          node,
          message: formatOxlintMessage(
            `E2E tests run on e2e and @e2e-dev/web, not Playwright (\`${specifier}\`).`,
            E2E_NO_PLAYWRIGHT_META,
          ),
        });
      }
    });
  },
};
