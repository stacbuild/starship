import { dirname, resolve } from "node:path";
import { evaluateZoneImport, formatOxlintMessage, ZoneRule } from "../../core/index.ts";
import { Schema } from "effect";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import { fileCandidates } from "./resolve.ts";
import {
  cachedOptions,
  isLintedFile,
  isRelativeSpecifier,
  owningWorkspace,
  packageRelative,
  repoRelative,
} from "./scope.ts";

const ZonedWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  zones: Schema.optionalKey(Schema.Array(ZoneRule)),
});

const ZoneOptions = Schema.Struct({
  root: Schema.String,
  workspaces: Schema.Array(ZonedWorkspace),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ZoneOptions));

export const importZones: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce a workspace's zones from starship.config.ts on relative imports inside the workspace, through @stacbuild/starship/core's evaluateZoneImport.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          workspaces: { type: "array", items: { type: "object" } },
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
    const zones = current?.zones;
    if (
      options === undefined ||
      rel === undefined ||
      current === undefined ||
      zones === undefined
    ) {
      return {};
    }
    const from = packageRelative(current, rel);
    return moduleSourceListeners((node, specifier) => {
      if (!isRelativeSpecifier(specifier)) {
        return;
      }
      const [target] = fileCandidates(resolve(dirname(file), specifier));
      const targetRel = target === undefined ? undefined : repoRelative(options.root, target);
      if (targetRel === undefined || owningWorkspace(options.workspaces, targetRel) !== current) {
        return;
      }
      const found = evaluateZoneImport(zones, from, packageRelative(current, targetRel));
      if (found !== undefined) {
        context.report({ node, message: formatOxlintMessage(found.detail, found.meta) });
      }
    });
  },
};
