import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isTestFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import {
  memberAccess,
  moduleSourceListeners,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "./ast.ts";

const BANNED_TIMER_IMPORTS = new Set([
  "node:timers",
  "timers",
  "node:timers/promises",
  "timers/promises",
]);

const BANNED_TIMER_GLOBALS = new Set(["setTimeout", "setInterval"]);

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
        "Disallow mock.module, vi.mock, and jest.mock in tests; wire fakes through Effect Layers instead.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestFile(context.filename)) {
      return {};
    }
    return {
      CallExpression(node) {
        const member = memberAccess(node.callee);
        if (
          member !== undefined &&
          ((member.obj === "mock" && member.prop === "module") ||
            ((member.obj === "vi" || member.obj === "jest") && member.prop === "mock"))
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
      description: "Disallow real timers and sleeps in tests; advance TestClock instead.",
    },
    schema: [],
  },
  create(context) {
    if (!isTestFile(context.filename)) {
      return {};
    }
    const timer = realTime("Tests never wait for real time.");
    return {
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
    if (!isTestFile(context.filename)) {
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
    if (!isTestFile(context.filename)) {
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
