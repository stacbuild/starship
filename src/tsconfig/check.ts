import { Array, Function, Option, Predicate } from "effect";
import { basename } from "node:path";
import type { PolicyFinding, RuleMeta, StarshipConfig, TsconfigWorkspace } from "../core/index.ts";
import { evaluateTsconfigs, packLayers } from "../core/index.ts";
import { tsconfigResolver } from "./resolve.ts";
import { declaredFiles } from "./workspace-files.ts";

export type TsconfigWaiver = {
  readonly matches: (file: string) => boolean;
  readonly sunset: string;
};

export type TsconfigFinding = {
  readonly level: "fail" | "waived";
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly meta: RuleMeta;
  readonly sunset?: string;
};

export type TsconfigReport = {
  readonly checked: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<TsconfigFinding>;
};

export type CheckTsconfigsOptions = {
  readonly files?: ReadonlyArray<string>;
  readonly effectPluginWaivers?: ReadonlyArray<TsconfigWaiver>;
};

const TYPESCRIPT_FILE = /\.(?:ts|tsx|mts|cts)$/;

const TSCONFIG_FILE = /^tsconfig(?:\..+)?\.json$/;

const EFFECT_PLUGIN_RULE = "starship/tsconfig-effect-plugin";

function findingOf(
  finding: PolicyFinding,
  effectPluginWaivers: ReadonlyArray<TsconfigWaiver>,
): TsconfigFinding {
  const file = finding.file ?? "tsconfig.json";
  const base = { rule: finding.rule, file, detail: finding.detail, meta: finding.meta };
  const waiver =
    finding.rule === EFFECT_PLUGIN_RULE
      ? Option.getOrUndefined(Array.findFirst(effectPluginWaivers, ({ matches }) => matches(file)))
      : undefined;
  return waiver === undefined
    ? { level: "fail", ...base }
    : { level: "waived", ...base, sunset: waiver.sunset };
}

function tsconfigOf(dir: string): string {
  return dir === "." ? "tsconfig.json" : `${dir}/tsconfig.json`;
}

export const checkTsconfigs: {
  (config: StarshipConfig, options?: CheckTsconfigsOptions): (root: string) => TsconfigReport;
  (root: string, config: StarshipConfig, options?: CheckTsconfigsOptions): TsconfigReport;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (root: string, config: StarshipConfig, options: CheckTsconfigsOptions = {}): TsconfigReport => {
    const { workspaces: declared, excluded } = declaredFiles(root, config, options.files);
    const resolveTsconfig = tsconfigResolver(root);
    const workspaces = Array.map(declared, ({ workspace, files }): TsconfigWorkspace => {
      const tsconfigs = Array.filter(
        files,
        (file) => TSCONFIG_FILE.test(basename(file)) && !excluded(file),
      );
      const resolved = Array.filter(
        Array.map(tsconfigs, resolveTsconfig),
        (entry) => "error" in entry || !entry.isSolution,
      );
      return {
        workspace: workspace.name,
        dir: workspace.dir,
        kind: workspace.kind,
        hasTypeScript: Array.some(files, (file) => TYPESCRIPT_FILE.test(file) && !excluded(file)),
        hasTsconfig: files.includes(tsconfigOf(workspace.dir)),
        tsconfigs: resolved,
      };
    });
    const relax = packLayers(config).tsconfig?.relax ?? [];
    const effect = Array.some(config.packs, (candidate) => candidate.pack === "effect");
    return {
      checked: Array.flatMap(workspaces, (workspace) =>
        Array.map(workspace.tsconfigs, ({ file }) => file),
      ),
      findings: Array.map(evaluateTsconfigs(workspaces, { relax, effect }), (finding) =>
        findingOf(finding, options.effectPluginWaivers ?? []),
      ),
    };
  },
);
