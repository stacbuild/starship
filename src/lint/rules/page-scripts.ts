import { resolve } from "node:path";
import type { FixWay, RuleMeta } from "../../core/index.ts";
import { formatOxlintMessage } from "../../core/index.ts";
import { Array, Schema, String } from "effect";
import { adapterOf } from "./adapter-paths.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { stringLiteralValue } from "./ast.ts";
import { scanIo } from "./io-modules.ts";
import { resolveModuleFiles } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  isVendorDriverPath,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const PageScriptOptions = Schema.Struct(ScopeFields);

type Workspace = (typeof PageScriptOptions.Type)["workspaces"][number];

const optionsOf = cachedOptions(Schema.decodeUnknownOption(PageScriptOptions));

const PAGE_SCRIPT_FILE_PATTERN = /\.page-script\.(?:ts|mts|cts)$/i;

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

export function isPageScriptFile(path: string): boolean {
  return PAGE_SCRIPT_FILE_PATTERN.test(path);
}

const PLACEMENT_WAY: FixWay = {
  safety: "care",
  text: "Move the page script to a platform or tooling package, or to src/http/** of the vendor package that drives the page, or to its src/drivers/** when it declares vendor: { drivers: true }.",
};

export const PAGE_SCRIPT_RULE_META: RuleMeta = {
  id: "starship/page-script-isolation",
  why: "Playwright serializes the functions of a *.page-script.{ts,mts,cts} file with toString() and runs them in a remote browser page, where no import of this repository exists. Those files may use fetch, timers, async, and other native APIs that Effect code may not. They stay in platform and tooling packages, in src/http/** of a vendor package, and in src/drivers/** of one that declares vendor: { drivers: true }, and load only other page scripts, so the suffix never hides ordinary code from those rules.",
  ways: [
    {
      safety: "safe",
      text: "Write `import type` for a type that the page script needs.",
    },
    {
      safety: "care",
      text: "Pass the value in as a serializable argument of page.evaluate or addInitScript.",
    },
    {
      safety: "care",
      text: "Move the code that needs the import into the adapter that runs the page script, and give the page script only the code that runs in the browser.",
    },
    PLACEMENT_WAY,
    {
      safety: "care",
      text: "Drop the .page-script suffix when the code runs in this repository's own process.",
    },
  ],
  example: {
    finding:
      'packages/shop/src/http/cart.page-script.ts: import { Effect } from "effect"; export const readCart = () => Effect.promise(() => fetch("/cart.js"))',
    fixed:
      'packages/shop/src/http/cart.page-script.ts: export const readCart = async () => (await fetch("/cart.js")).text()',
  },
};

function mayHoldPageScripts(workspace: Workspace, path: string): boolean {
  switch (workspace.kind) {
    case "platform":
    case "tooling":
      return true;
    case "vendor":
      return adapterOf(path) === "http" || isVendorDriverPath(workspace, path);
    default:
      return false;
  }
}

function loadsPageScript(file: string, specifier: string, root: string): boolean {
  return (
    (String.startsWith("./")(specifier) || String.startsWith("../")(specifier)) &&
    Array.every(resolveModuleFiles(file, specifier, [], root), isPageScriptFile)
  );
}

export const pageScriptIsolation: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow *.page-script.{ts,mts,cts} files, whose functions run in a remote browser page, only in platform and tooling workspaces, in src/http/** of vendor workspaces, and in src/drivers/** of vendor workspaces that declare vendor: { drivers: true }, and reject every value import, re-export, import(), and require() in them except a relative load of another page script. Type-only imports pass.",
    },
    schema: [
      {
        type: "object",
        properties: SCOPE_SCHEMA_PROPERTIES,
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options =
      isLintedFile(context.filename) && isPageScriptFile(context.filename)
        ? optionsOf(context.options)
        : undefined;
    const file = resolve(context.filename);
    const rel = options === undefined ? undefined : repoRelative(options.root, file);
    const workspace =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (options === undefined || rel === undefined || workspace === undefined) {
      return {};
    }
    const reportLoad = (node: AstNode, loaded: string): void => {
      context.report({
        node,
        message: formatOxlintMessage(
          `${rel} must not load ${loaded}: a page script runs in a remote browser page, so its only value imports are relative *.page-script.{ts,mts,cts} files.`,
          PAGE_SCRIPT_RULE_META,
        ),
      });
    };
    return {
      Program(program) {
        if (!mayHoldPageScripts(workspace, packageRelative(workspace, rel))) {
          context.report({
            loc: FILE_START,
            message: formatOxlintMessage(
              `${rel} is a page script in ${describeWorkspace(workspace)}; page scripts belong in platform or tooling workspaces, in src/http/** of a vendor workspace, or in src/drivers/** of one that declares vendor: { drivers: true }.`,
              { ...PAGE_SCRIPT_RULE_META, ways: [PLACEMENT_WAY] },
            ),
          });
        }
        for (const { node, specifier, typeOnly } of scanIo(program).modules) {
          if (!typeOnly && !loadsPageScript(file, specifier, options.root)) {
            reportLoad(node, `"${specifier}"`);
          }
        }
      },
      ImportExpression(node) {
        if (stringLiteralValue(node.source) === undefined) {
          reportLoad(node, "a computed module");
        }
      },
      CallExpression(node) {
        if (
          node.callee?.type === "Identifier" &&
          node.callee.name === "require" &&
          stringLiteralValue(node.arguments?.[0]) === undefined
        ) {
          reportLoad(node, "a computed module");
        }
      },
    };
  },
};
