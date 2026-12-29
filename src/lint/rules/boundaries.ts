import { dirname, resolve } from "node:path";
import type { CompiledWorkspace, WaiverRecord } from "../../core/index.ts";
import {
  CompiledPolicy as CompiledPolicySchema,
  CORE_RULE_META,
  evaluateImport,
  formatOxlintMessage,
  packageNameOf,
  workspaceOf,
} from "../../core/index.ts";
import { Array, Schema } from "effect";
import { GUARDS_SCHEMA_PROPERTY, GuardsField, withGuardNote } from "../guards.ts";
import { withKindMove } from "../kind-moves.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { moduleSourceListeners, withCallListener } from "./ast.ts";
import { ResolvablePackage, tsconfigPathTarget } from "./resolve.ts";
import {
  cachedOptions,
  isLintedFile,
  isRelativeSpecifier,
  owningWorkspace,
  packageRelative,
  repoRelative,
} from "./scope.ts";

const ImportWaiver = Schema.Struct({ from: Schema.String, target: Schema.String });

const BoundaryOptions = Schema.Struct({
  root: Schema.String,
  policy: CompiledPolicySchema,
  waivers: ImportWaiver.pipe(Schema.Array, Schema.optionalKey),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
  ...GuardsField,
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(BoundaryOptions));

type BoundaryOptions = typeof BoundaryOptions.Type;

type Target = {
  readonly workspace: CompiledWorkspace | undefined;
  readonly unnamed?: "relative path" | "tsconfig paths alias";
};

const DECLARATION_FILE = /\.d\.[cm]?ts$/;

function workspaceAt(
  { policy, root }: BoundaryOptions,
  path: string,
): CompiledWorkspace | undefined {
  const rel = repoRelative(root, path);
  return rel === undefined ? undefined : owningWorkspace(policy.workspaces, rel);
}

function targetOf(
  options: BoundaryOptions,
  current: CompiledWorkspace,
  fromFile: string,
  specifier: string,
): Target {
  if (isRelativeSpecifier(specifier)) {
    const path = resolve(dirname(fromFile), specifier);
    return { workspace: workspaceAt(options, path), unnamed: "relative path" };
  }
  const named = workspaceOf(options.policy, packageNameOf(specifier));
  const path = named === undefined ? tsconfigPathTarget(options, fromFile, specifier) : undefined;
  if (path === undefined || DECLARATION_FILE.test(path)) {
    return { workspace: named };
  }
  const aliased = workspaceAt(options, path);
  return aliased === current
    ? { workspace: undefined }
    : { workspace: aliased, unnamed: "tsconfig paths alias" };
}

export const boundaryImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce the starship.config.ts kind boundaries, database slices, UI browser boundary, and custom rules on every import, through @stacbuild/starship/core's evaluateImport. An import that reaches another workspace by a relative path or a tsconfig paths alias is reported too: only the package name crosses a workspace boundary.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          policy: { type: "object" },
          waivers: { type: "array", items: { type: "object" } },
          packages: { type: "array", items: { type: "object" } },
          ...GUARDS_SCHEMA_PROPERTY,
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
        : owningWorkspace(options.policy.workspaces, rel);
    if (options === undefined || rel === undefined || current === undefined) {
      return {};
    }
    const inTest = isTestSupportFile(file);
    const waivers: ReadonlyArray<WaiverRecord> = Array.map(options.waivers ?? [], (waiver) => ({
      status: "active",
      kind: "import",
      from: waiver.from,
      target: waiver.target,
    }));
    const fromFileRelative = packageRelative(current, rel);
    const guarded = (message: string): string =>
      withGuardNote(message, "starship/boundary-imports", options.guards, rel);

    const checkImport = (node: AstNode, specifier: string): void => {
      const target = targetOf(options, current, file, specifier);
      const targetPackage = target.workspace?.name;
      const input = {
        fromPackage: current.name,
        fromFileRelative,
        specifier,
        isTest: inTest,
        waivers,
      };
      const found = evaluateImport(
        options.policy,
        targetPackage === undefined ? input : { ...input, targetPackage },
      );
      if (found !== undefined) {
        const meta =
          target.workspace === undefined
            ? found.meta
            : withKindMove(found.meta, { from: current, to: target.workspace });
        context.report({ node, message: guarded(formatOxlintMessage(found.detail, meta)) });
        return;
      }
      if (
        target.unnamed !== undefined &&
        targetPackage !== undefined &&
        targetPackage !== current.name
      ) {
        context.report({
          node,
          message: guarded(
            formatOxlintMessage(
              `Import ${targetPackage} by its package name, not by the ${target.unnamed} "${specifier}".`,
              LINT_RULE_META["starship/boundary-imports"],
            ),
          ),
        });
      }
    };

    return withCallListener(moduleSourceListeners(checkImport), (node) => {
      if (
        current.kind === "domain" &&
        !inTest &&
        node.callee?.type === "Identifier" &&
        node.callee.name === "fetch"
      ) {
        context.report({
          node,
          message: formatOxlintMessage(
            `Domain package ${current.name} must not call raw \`fetch\`.`,
            CORE_RULE_META["starship/domain-no-fetch"],
          ),
        });
      }
    });
  },
};
