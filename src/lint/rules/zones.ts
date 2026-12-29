import { resolve } from "node:path";
import {
  evaluateZoneImport,
  formatOxlintMessage,
  packageNameOf,
  ZoneRule,
} from "../../core/index.ts";
import { Schema } from "effect";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import {
  cachedOptions,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
} from "./scope.ts";

const ZonedWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  zones: ZoneRule.pipe(Schema.Array, Schema.optionalKey),
});

const ZoneOptions = Schema.Struct({
  root: Schema.String,
  workspaces: Schema.Array(ZonedWorkspace),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ZoneOptions));

export const importZone: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce a workspace's zones from starship.config.ts on imports inside the workspace by a relative path, a tsconfig paths alias, or a # subpath import, through @stacbuild/starship/core's evaluateZoneImport.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          workspaces: { type: "array", items: { type: "object" } },
          packages: { type: "array", items: { type: "object" } },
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
      if (packageNameOf(specifier) === current.name) {
        return;
      }
      const [target] = repositoryTargets(options, file, specifier);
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
