import { resolve } from "node:path";
import { Array, Schema } from "effect";
import type { RuntimeTarget } from "../../core/index.ts";
import { formatOxlintMessage, matchGlobWithin } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isProductionFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { globalReferences } from "./global-references.ts";
import { runtimeGaps, SHARED_IO } from "./runtime-apis.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const RuntimeTargetsOptions = Schema.Struct(ScopeFields);

type RuntimeTargetsOptions = typeof RuntimeTargetsOptions.Type;

type TargetedFile = {
  readonly rel: string;
  readonly workspace: RuntimeTargetsOptions["workspaces"][number];
  readonly targets: ReadonlyArray<RuntimeTarget>;
};

const optionsOf = cachedOptions(Schema.decodeUnknownOption(RuntimeTargetsOptions));

function targetedFile(filename: string, options: RuntimeTargetsOptions): TargetedFile | undefined {
  const rel = isProductionFile(filename) ? repoRelative(options.root, filename) : undefined;
  const workspace = rel === undefined ? undefined : owningWorkspace(options.workspaces, rel);
  if (rel === undefined || workspace?.targets === undefined) {
    return undefined;
  }
  const served = Array.some(workspace.uiServerPaths ?? [], (path) =>
    matchGlobWithin(path, packageRelative(workspace, rel)),
  );
  return served ? undefined : { rel, workspace, targets: workspace.targets };
}

const listed = (names: ReadonlyArray<string>): string =>
  names.length < 2
    ? Array.join(names, "")
    : `${Array.join(names.slice(0, -1), ", ")} and ${names.at(-1)}`;

export const runtimeTargets: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "In the production files of a shared or ui workspace that declares targets, reject a global or a static API that one of those runtimes lacks, such as Intl.Segmenter or Temporal on hermes, Buffer in a browser, or DOMParser on node. Workspaces without targets and files under ui.serverPaths pass, and so do types and typeof checks. starship/io-imports reports document, window, storage, and HTTP in shared workspaces.",
    },
    schema: [{ type: "object", properties: SCOPE_SCHEMA_PROPERTIES, additionalProperties: false }],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file =
      options === undefined ? undefined : targetedFile(resolve(context.filename), options);
    if (file === undefined) {
      return {};
    }
    const { rel, workspace, targets } = file;
    const gaps = runtimeGaps(targets);
    const watched = new Set(
      Array.filter([...gaps.keys()], (name) => workspace.kind === "ui" || !SHARED_IO.has(name)),
    );
    return {
      Program(program) {
        for (const { node, name } of globalReferences(program, watched)) {
          context.report({
            node,
            message: formatOxlintMessage(
              `${rel} uses \`${name}\`, which is missing on ${listed(gaps.get(name) ?? [])}; ${describeWorkspace(workspace)} targets ${listed(targets)}.`,
              LINT_RULE_META["starship/runtime-targets"],
            ),
          });
        }
      },
    };
  },
};
