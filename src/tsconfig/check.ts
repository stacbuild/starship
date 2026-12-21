import { basename } from "node:path";
import type { PolicyFinding, RuleMeta, StarshipConfig, TsconfigWorkspace } from "../core/index.ts";
import { compilePolicy, evaluateTsconfigs, matchGlobWithin, packLayers } from "../core/index.ts";
import { discoverWorkspaces, listRepoFiles, ownerDir } from "../dag/index.ts";
import { tsconfigResolver } from "./resolve.ts";

export type TsconfigFinding = {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly meta: RuleMeta;
};

export type TsconfigReport = {
  readonly checked: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<TsconfigFinding>;
};

export type CheckTsconfigsOptions = {
  readonly files?: ReadonlyArray<string>;
};

const TYPESCRIPT_FILE = /\.(?:ts|tsx|mts|cts)$/;

const TSCONFIG_FILE = /^tsconfig(?:\..+)?\.json$/;

function findingOf(finding: PolicyFinding): TsconfigFinding {
  return {
    rule: finding.rule,
    file: finding.file ?? "tsconfig.json",
    detail: finding.detail,
    meta: finding.meta,
  };
}

function tsconfigOf(dir: string): string {
  return dir === "." ? "tsconfig.json" : `${dir}/tsconfig.json`;
}

export function checkTsconfigs(
  root: string,
  config: StarshipConfig,
  options: CheckTsconfigsOptions = {},
): TsconfigReport {
  const pack = packLayers(config).tsconfig;
  const exclude = pack?.exclude ?? [];
  const excluded = (file: string): boolean =>
    exclude.some((pattern) => matchGlobWithin(pattern, file));
  const discovered = discoverWorkspaces(root).workspaces;
  const declared = compilePolicy(
    config,
    discovered.map(({ name, dir }) => ({ name, dir })),
  ).workspaces;
  const dirs = discovered.map((workspace) => workspace.dir);
  const owned = new Map<string, Array<string>>();
  for (const file of options.files ?? listRepoFiles(root)) {
    const owner = ownerDir(dirs, file);
    if (owner !== undefined) {
      const list = owned.get(owner) ?? [];
      list.push(file);
      owned.set(owner, list);
    }
  }
  const resolveTsconfig = tsconfigResolver(root);
  const workspaces = declared.map((workspace): TsconfigWorkspace => {
    const files = owned.get(workspace.dir) ?? [];
    const tsconfigs = files.filter((file) => TSCONFIG_FILE.test(basename(file)) && !excluded(file));
    const resolved = tsconfigs
      .map(resolveTsconfig)
      .filter((entry) => "error" in entry || !entry.isSolution);
    return {
      workspace: workspace.name,
      dir: workspace.dir,
      hasTypeScript: files.some((file) => TYPESCRIPT_FILE.test(file) && !excluded(file)),
      hasTsconfig: files.includes(tsconfigOf(workspace.dir)),
      tsconfigs: resolved,
    };
  });
  const relax = pack?.relax ?? [];
  const effect = config.packs.some((candidate) => candidate.pack === "effect");
  return {
    checked: workspaces.flatMap((workspace) => workspace.tsconfigs.map(({ file }) => file)),
    findings: evaluateTsconfigs(workspaces, { relax, effect }).map(findingOf),
  };
}
