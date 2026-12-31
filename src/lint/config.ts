import type { CompiledPolicy, StarshipConfig } from "../core/index.ts";
import {
  compilePolicy,
  hasDomainReads,
  hasSharedSchemas,
  hasVendorDrivers,
  hasVendorParsers,
  isUiLibrary,
  packLayers,
  uiServerOf,
} from "../core/index.ts";
import { Array, Function, Record, Result } from "effect";
import { boundariesLayer } from "./layers/boundaries.ts";
import type { ImportWaiverOption } from "./layers/boundaries.ts";
import { bugsLayer } from "./layers/bugs.ts";
import { composeLayers } from "./layers/compose.ts";
import type { LintLayer, RuleTable } from "./layers/layer.ts";
import { packOf, packsLayer } from "./layers/packs.ts";
import type { ExternalImportBan } from "./layers/packs.ts";
import { proseLayer } from "./layers/prose.ts";
import { styleLayer } from "./layers/style.ts";
import { testingLayer } from "./layers/testing.ts";
import type { JsPlugin, OxlintConfig, OxlintOverride } from "./oxlint-types.ts";
import { databaseReexporters } from "./database-reexporters.ts";
import type { RuleScope } from "./rule-entries.ts";
import { decodeOxlintOverrides, decodeOxlintRules, definedFields } from "./rule-entries.ts";
import { workspaceGuards } from "./guards.ts";
import { discoverLintWorkspaces } from "./workspaces.ts";

export type { ImportWaiverOption } from "./layers/boundaries.ts";
export { DEFAULT_REACT_HOOK_FILES, REACT_HOOK_RULES } from "./layers/bugs.ts";
export { STARSHIP_PLUGIN_NAME, STARSHIP_PLUGIN_SPECIFIER } from "./layers/compose.ts";
export type { RuleTable } from "./layers/layer.ts";
export type { ExternalImportBan } from "./layers/packs.ts";
export {
  DEFAULT_DETERMINISTIC_KINDS,
  EFFECT_PLUGIN_NAME,
  KIND_AWARE_RULES,
  ORACLE_PLUGIN_NAME,
} from "./layers/packs.ts";
export { EFFECT_TEST_BLOCKS } from "./layers/testing.ts";

export type JsPluginDescriptor = JsPlugin;

export type StarshipOxlintOptions = {
  readonly bugs?: boolean | { readonly typeAware?: boolean | undefined } | undefined;
  readonly style?: boolean | undefined;
  readonly testing?:
    boolean | { readonly testBlocks?: ReadonlyArray<string> | undefined } | undefined;
  readonly noProseComments?: boolean | undefined;
  readonly reactHookFiles?: ReadonlyArray<string> | undefined;
  readonly ignorePatterns?: ReadonlyArray<string> | undefined;
  readonly jsPlugins?: ReadonlyArray<JsPluginDescriptor> | undefined;
  readonly rules?: RuleTable | undefined;
  readonly overrides?: ReadonlyArray<OxlintOverride> | undefined;
};

export type ToOxlintOptions = {
  readonly root: string;
  readonly waivers?: ReadonlyArray<ImportWaiverOption>;
  readonly quarantinePaths?: ReadonlyArray<string>;
  readonly overrides?: ReadonlyArray<OxlintOverride>;
  readonly lintOverrides?: ReadonlyArray<OxlintOverride>;
  readonly jsPlugins?: ReadonlyArray<JsPluginDescriptor>;
  readonly extraRules?: RuleTable;
  readonly ignorePatterns?: ReadonlyArray<string>;
  readonly externalImports?: ReadonlyArray<ExternalImportBan>;
};

export function createStarshipOxlintConfig(options: StarshipOxlintOptions = {}): OxlintConfig {
  const { bugs = true, style = true, testing = true } = options;
  const typeAware = bugs !== false && (bugs === true || bugs.typeAware !== false);
  const layers: ReadonlyArray<LintLayer | false> = [
    bugs !== false && bugsLayer({ reactHookFiles: options.reactHookFiles ?? [], typeAware }),
    style && styleLayer(),
    testing !== false &&
      testingLayer({ testBlocks: (testing === true ? undefined : testing.testBlocks) ?? [] }),
    options.noProseComments === true && proseLayer({}),
  ];
  return composeLayers({
    layers: Array.filter(layers, (layer) => layer !== false),
    typeAware,
    rules: [options.rules ?? {}],
    overrides: options.overrides,
    ignorePatterns: options.ignorePatterns,
    jsPlugins: options.jsPlugins,
  });
}

function scopeOf(root: string, policy: CompiledPolicy): RuleScope {
  return {
    root,
    workspaces: Array.map(policy.workspaces, (workspace) => {
      const { name, dir, kind, db, wire, targets } = workspace;
      const server = uiServerOf(workspace);
      return definedFields({
        name,
        dir,
        kind,
        db,
        wire,
        targets: targets === undefined ? undefined : [...targets],
        uiServerPaths: server === undefined ? undefined : [...server.serverPaths],
        uiLibrary: isUiLibrary(workspace) ? true : undefined,
        domainReads: hasDomainReads(workspace) ? true : undefined,
        sharedSchemas: hasSharedSchemas(workspace) ? true : undefined,
        vendorParsers: hasVendorParsers(workspace) ? true : undefined,
        vendorDrivers: hasVendorDrivers(workspace) ? true : undefined,
      });
    }),
  };
}

function unwrap<A>(result: Result.Result<A, string>): A {
  if (Result.isFailure(result)) {
    throw new Error(result.failure);
  }
  return result.success;
}

export const toOxlintConfig: {
  (options: ToOxlintOptions): (config: StarshipConfig) => OxlintConfig;
  (config: StarshipConfig, options: ToOxlintOptions): OxlintConfig;
} = Function.dual(2, (config: StarshipConfig, options: ToOxlintOptions): OxlintConfig => {
  const { root } = options;
  const discovered = discoverLintWorkspaces(root);
  const policy = compilePolicy(
    config,
    Array.map(discovered, ({ name, dir, exports }) => ({
      name,
      dir,
      exports: Record.keys(exports),
    })),
  );
  const scope = scopeOf(root, policy);
  const databasePackages = [
    ...new Set([
      ...policy.ormPackages,
      ...databaseReexporters(root, discovered, policy.ormPackages),
    ]),
  ];
  const pyramid = packLayers(config);
  const oxlintPack = packOf(config, "oxlint");
  const packRules = unwrap(decodeOxlintRules(oxlintPack?.rules ?? {}));
  const packOverrides = unwrap(decodeOxlintOverrides(oxlintPack?.overrides ?? []));
  const typeAware = pyramid.lintBugs !== undefined && pyramid.lintBugs.typeAware !== false;
  const guards = workspaceGuards(root, config, policy);
  const reactHookFiles = Array.flatMap(policy.workspaces, (workspace) =>
    workspace.kind !== "ui" ? [] : [workspace.dir === "." ? "**" : `${workspace.dir}/**`],
  );
  const layers: ReadonlyArray<LintLayer | false> = [
    pyramid.boundaries !== undefined &&
      boundariesLayer({
        root,
        policy,
        discovered,
        waivers: options.waivers ?? [],
        quarantinePaths: options.quarantinePaths ?? [],
        guards,
      }),
    pyramid.lintBugs !== undefined && bugsLayer({ reactHookFiles, typeAware }),
    pyramid.lintStyle !== undefined && styleLayer({ root, guards }),
    pyramid.testing !== undefined && testingLayer({ testBlocks: pyramid.testing.testBlocks ?? [] }),
    pyramid.prose !== undefined && proseLayer(pyramid.prose),
    packsLayer({
      config,
      root,
      scope,
      policy,
      databasePackages,
      discovered,
      jsPluginNames: new Set(Array.map(options.jsPlugins ?? [], (plugin) => plugin.name)),
      externalImports: options.externalImports ?? [],
      guards,
    }),
  ];
  return composeLayers({
    layers: Array.filter(layers, (layer) => layer !== false),
    typeAware,
    rules: [packRules, options.extraRules ?? {}],
    scope,
    overrides: [...packOverrides, ...(options.overrides ?? []), ...(options.lintOverrides ?? [])],
    ignorePatterns: [...(oxlintPack?.ignorePatterns ?? []), ...(options.ignorePatterns ?? [])],
    jsPlugins: options.jsPlugins,
  });
});
