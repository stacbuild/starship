import { formatOxlintMessage, matchModulePattern, matchPackagePattern } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isOracleFile, isTestkitFile, isTestSupportFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import {
  memberAccess,
  memberName,
  moduleSourceListeners,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "./ast.ts";
import { liveClockWaits } from "./test-timers.ts";

const BANNED_TIMER_IMPORTS = new Set([
  "node:timers",
  "timers",
  "node:timers/promises",
  "timers/promises",
]);

const BANNED_TIMER_GLOBALS = new Set(["setTimeout", "setInterval"]);

const MODULE_MOCKS: ReadonlySet<string> = new Set(["mock", "doMock"]);

const BANNED_TIMER_MEMBERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["globalThis", BANNED_TIMER_GLOBALS],
  ["global", BANNED_TIMER_GLOBALS],
  ["window", BANNED_TIMER_GLOBALS],
  ["self", BANNED_TIMER_GLOBALS],
  ["Bun", new Set(["sleep", "sleepSync"])],
  ["AbortSignal", new Set(["timeout"])],
]);

const INLINE_DISABLE_PATTERN =
  /^\s*(?:eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|bun-lint-disable(?:-next-line|-line)?)\b/;

const SOURCE_FILE_EXT_PATTERN = /\.(?:[cm]?ts|tsx)$/i;

const NON_REFERENCE_PARENTS = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportSpecifier",
  "MethodDefinition",
  "FunctionDeclaration",
  "FunctionExpression",
  "ClassDeclaration",
  "ClassExpression",
  "LabeledStatement",
  "BreakStatement",
  "ContinueStatement",
  "TSTypeQuery",
  "TSQualifiedName",
]);

const realTime = (detail: string): string =>
  formatOxlintMessage(detail, LINT_RULE_META["starship/no-real-timers-in-tests"]);

function isBannedGlobalReference(node: AstNode): boolean {
  const parent = node.parent;
  if (parent === undefined || parent === null) {
    return true;
  }
  if (NON_REFERENCE_PARENTS.has(parent.type)) {
    return false;
  }
  if (parent.type === "VariableDeclarator") {
    return parent.init === node;
  }
  if (parent.type === "ArrowFunctionExpression") {
    return parent.body === node;
  }
  if (parent.type === "Property") {
    return parent.value === node && parent.parent?.type !== "ObjectPattern";
  }
  if (parent.type === "PropertyDefinition") {
    return parent.value === node;
  }
  if (parent.type === "MemberExpression") {
    return parent.object === node || parent.computed === true;
  }
  return true;
}

function containsTsSourcePath(node: AstNode | null | undefined): boolean {
  if (node === undefined || node === null) {
    return false;
  }
  const literal = stringLiteralValue(node);
  if (literal !== undefined) {
    return SOURCE_FILE_EXT_PATTERN.test(literal);
  }
  if (node.type === "TemplateLiteral") {
    return SOURCE_FILE_EXT_PATTERN.test(node.quasis?.at(-1)?.value?.raw ?? "");
  }
  return (
    node.type === "CallExpression" &&
    (node.arguments ?? []).some((arg) => containsTsSourcePath(arg))
  );
}

function isFileReadCall(callee: AstNode | null | undefined): boolean {
  if (
    callee?.type === "Identifier" &&
    (callee.name === "readFileSync" || callee.name === "readFile")
  ) {
    return true;
  }
  const member = memberAccess(callee);
  return (
    member !== undefined &&
    ((member.obj === "Bun" && member.prop === "file") ||
      member.prop === "readFileSync" ||
      member.prop === "readFile")
  );
}

export const noModuleMock: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow mock.module, vi.mock, vi.doMock, jest.mock, and jest.doMock in tests and testkits; wire fakes through Effect Layers instead.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    return {
      CallExpression(node) {
        const member = memberAccess(node.callee);
        if (
          member !== undefined &&
          ((member.obj === "mock" && member.prop === "module") ||
            ((member.obj === "vi" || member.obj === "jest") && MODULE_MOCKS.has(member.prop)))
        ) {
          context.report({
            node,
            message: formatOxlintMessage(
              `Tests must not call \`${member.obj}.${member.prop}\`.`,
              LINT_RULE_META["starship/no-module-mock"],
            ),
          });
        }
      },
    };
  },
};

export const noRealTimersInTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow real timers and sleeps in tests, and Effect.sleep and Effect.delay that run on the live clock; advance TestClock instead.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    const timer = realTime("Tests never wait for real time.");
    return {
      Program(program) {
        const allowLoose = isTestkitFile(context.filename) || isOracleFile(context.filename);
        for (const { node, name } of liveClockWaits(program, allowLoose)) {
          context.report({
            node,
            message: realTime(
              `Tests never wait on the live clock with \`${name}\` (use \`it.effect\` or \`TestClock.layer()\`).`,
            ),
          });
        }
      },
      ...moduleSourceListeners((node, specifier) => {
        if (BANNED_TIMER_IMPORTS.has(specifier)) {
          context.report({ node, message: timer });
        } else if (specifier === "@effect/vitest") {
          context.report({
            node,
            message: realTime("Bun tests must not import `@effect/vitest`."),
          });
        }
      }),
      Identifier(node) {
        if (
          node.name !== undefined &&
          BANNED_TIMER_GLOBALS.has(node.name) &&
          isBannedGlobalReference(node)
        ) {
          context.report({ node, message: timer });
        }
      },
      MemberExpression(node) {
        const member = memberAccess(node);
        if (member !== undefined && BANNED_TIMER_MEMBERS.get(member.obj)?.has(member.prop)) {
          context.report({ node, message: timer });
        }
      },
      VariableDeclarator(node) {
        const init = unwrapTypeWrappers(node.init);
        if (node.id?.type !== "ObjectPattern" || init?.type !== "Identifier") {
          return;
        }
        const banned = BANNED_TIMER_MEMBERS.get(init.name ?? "");
        for (const property of node.id.properties ?? []) {
          const name = property?.type === "Property" ? propertyName(property.key) : undefined;
          if (property !== null && name !== undefined && banned?.has(name) === true) {
            context.report({ node: property, message: timer });
          }
        }
      },
    };
  },
};

export const noSourceReadsInTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow tests that read .ts/.tsx source files from disk to inspect implementation text.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    return {
      CallExpression(node) {
        if (isFileReadCall(node.callee) && containsTsSourcePath(node.arguments?.[0])) {
          context.report({
            node,
            message: formatOxlintMessage(
              "Tests must not read TypeScript source files.",
              LINT_RULE_META["starship/no-source-reads-in-tests"],
            ),
          });
        }
      },
    };
  },
};

export const noInlineLintDisableInTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow inline lint-disable comments in test files.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    const message = formatOxlintMessage(
      "Test files must not switch lint rules off inline.",
      LINT_RULE_META["starship/no-inline-lint-disable-in-tests"],
    );
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (INLINE_DISABLE_PATTERN.test(comment.value)) {
            context.report({ loc: comment.loc, message });
          }
        }
      },
    };
  },
};

const TEST_RUNNERS: ReadonlySet<string> = new Set([
  "bun:test",
  "vitest",
  "@jest/globals",
  "node:test",
]);

const DOUBLE_IMPORTS: ReadonlySet<string> = new Set(["spyOn", "mock", "fn"]);

const RUNNER_OBJECTS: ReadonlySet<string> = new Set(["vi", "jest"]);

const RUNNER_DOUBLES: ReadonlySet<string> = new Set(["fn", "spyOn", "mocked"]);

const SPY_MATCHERS: ReadonlySet<string> = new Set([
  "toHaveBeenCalled",
  "toHaveBeenCalledTimes",
  "toHaveBeenCalledWith",
  "toHaveBeenLastCalledWith",
  "toHaveBeenNthCalledWith",
  "toHaveReturned",
  "toHaveReturnedTimes",
  "toHaveReturnedWith",
  "toHaveLastReturnedWith",
  "toHaveNthReturnedWith",
  "toBeCalled",
  "toBeCalledTimes",
  "toBeCalledWith",
  "toReturn",
  "toReturnTimes",
  "toReturnWith",
  "toLastReturnedWith",
  "toNthReturnedWith",
]);

const SNAPSHOT_MATCHERS: ReadonlySet<string> = new Set([
  "toMatchSnapshot",
  "toMatchInlineSnapshot",
  "toMatchFileSnapshot",
  "toThrowErrorMatchingSnapshot",
  "toThrowErrorMatchingInlineSnapshot",
]);

const DOM_RENDER_MODULES: ReadonlyArray<string> = [
  "react-dom/server",
  "react-dom/server.*",
  "react-dom/static",
  "react-dom/static.*",
  "react-dom/test-utils",
  "react-test-renderer",
  "jsdom",
  "happy-dom",
  "linkedom",
];

const DOM_RENDER_PACKAGES: ReadonlyArray<string> = ["@testing-library/*", "@happy-dom/*"];

export const noTestDoubles: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow test doubles in tests and testkits: spyOn, mock, and fn imported from bun:test, vitest, @jest/globals, or node:test; vi.fn, vi.spyOn, vi.mocked, jest.fn, jest.spyOn, jest.mocked; and the call-recording matchers such as toHaveBeenCalled. Doubles are resolved by import binding, so Effect's Layer.mock passes.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    const runnerObjects = new Set(RUNNER_OBJECTS);
    const namespaces = new Set<string>();
    const report = (node: AstNode, what: string): void => {
      context.report({
        node,
        message: formatOxlintMessage(
          `Tests must not build or assert on test doubles (\`${what}\`).`,
          LINT_RULE_META["starship/no-test-doubles"],
        ),
      });
    };
    return {
      ImportDeclaration(node) {
        const source = stringLiteralValue(node.source) ?? "";
        const runner = TEST_RUNNERS.has(source);
        for (const specifier of node.specifiers ?? []) {
          const local = specifier?.local?.name;
          const imported = propertyName(specifier?.imported) ?? "";
          if (specifier === null || local === undefined) {
            continue;
          }
          if (!runner) {
            runnerObjects.delete(local);
          } else if (specifier.type === "ImportNamespaceSpecifier") {
            namespaces.add(local);
          } else if (DOUBLE_IMPORTS.has(imported)) {
            report(specifier, `${imported} from "${source}"`);
          } else if (RUNNER_OBJECTS.has(imported)) {
            runnerObjects.add(local);
          }
        }
      },
      MemberExpression(node) {
        const member = memberAccess(node);
        const name = memberName(node);
        if (
          member !== undefined &&
          ((namespaces.has(member.obj) && DOUBLE_IMPORTS.has(member.prop)) ||
            (runnerObjects.has(member.obj) && RUNNER_DOUBLES.has(member.prop)))
        ) {
          report(node, `${member.obj}.${member.prop}`);
        } else if (name !== undefined && SPY_MATCHERS.has(name)) {
          report(node, name);
        }
      },
    };
  },
};

export const noSnapshotTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow snapshot assertions in tests and testkits: toMatchSnapshot, toMatchInlineSnapshot, toMatchFileSnapshot, toThrowErrorMatchingSnapshot, toThrowErrorMatchingInlineSnapshot, and expect.addSnapshotSerializer.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    return {
      MemberExpression(node) {
        const member = memberAccess(node);
        const name = memberName(node);
        const snapshot =
          name !== undefined &&
          (SNAPSHOT_MATCHERS.has(name) ||
            (member?.obj === "expect" && name === "addSnapshotSerializer"));
        if (snapshot) {
          context.report({
            node,
            message: formatOxlintMessage(
              `Tests must not assert snapshots (\`${name}\`).`,
              LINT_RULE_META["starship/no-snapshot-tests"],
            ),
          });
        }
      },
    };
  },
};

export const noDomRenderTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow DOM rendering in tests and testkits: imports of react-dom/server, react-dom/static, react-dom/test-utils, react-test-renderer, @testing-library/*, jsdom, happy-dom, @happy-dom/*, and linkedom.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestSupportFile(context.filename)) {
      return {};
    }
    return moduleSourceListeners((node, specifier) => {
      if (
        DOM_RENDER_MODULES.some((pattern) => matchModulePattern(pattern, specifier)) ||
        DOM_RENDER_PACKAGES.some((pattern) => matchPackagePattern(pattern, specifier))
      ) {
        context.report({
          node,
          message: formatOxlintMessage(
            `Tests must not render DOM markup through "${specifier}".`,
            LINT_RULE_META["starship/no-dom-render-tests"],
          ),
        });
      }
    });
  },
};
