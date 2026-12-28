import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join, posix } from "node:path";
import { Option, Schema } from "effect";
import type { PackageExports, RuleMeta, StarshipConfig } from "../core/index.ts";
import {
  compilePolicy,
  isSourceFile,
  isTestFile,
  isTestkitFile,
  isTestSupportFile,
  matchGlobWithin,
  packLayers,
} from "../core/index.ts";
import type { DiscoveredWorkspace } from "../dag/index.ts";
import { discoverWorkspaces, listRepoFiles } from "../dag/index.ts";
import { tsconfigResolver } from "../tsconfig/index.ts";
import { deadCodeEntries, isModuleFile } from "./entries.ts";
import { ALL_NAMES, findDeadCode } from "./graph.ts";
import type { DeadCodeGraph, GraphEdge, GraphModule } from "./graph.ts";
import type { DeadCodeRuleId } from "./meta.ts";
import { DEADCODE_RULE_META } from "./meta.ts";
import { findMisnamedTests, misnamedTestDetail } from "./misnamed-tests.ts";
import type { Resolver } from "./resolve.ts";
import { createResolver } from "./resolve.ts";
import type { ScannedExport, ScannedModule } from "./scan.ts";
import { scanModule } from "./scan.ts";

export type DeadCodeWaiver = {
  readonly path: string;
  readonly rule: string;
  readonly sunset: string;
};

export type CheckDeadCodeOptions = {
  readonly files?: ReadonlyArray<string>;
  readonly waivers?: ReadonlyArray<DeadCodeWaiver>;
};

export type DeadCodeFinding = {
  readonly level: "fail" | "waived";
  readonly rule: DeadCodeRuleId;
  readonly file: string;
  readonly detail: string;
  readonly meta: RuleMeta;
  readonly sunset?: string;
};

export type DeadCodeReport = {
  readonly files: number;
  readonly reachable: number;
  readonly unusedExports: number;
  readonly findings: ReadonlyArray<DeadCodeFinding>;
  readonly notes: ReadonlyArray<string>;
};

type Scanned = {
  readonly file: string;
  readonly scan: ScannedModule;
};

const SHEBANG = /^#!.*\b(?:bun|node|deno)\b/;

const RootManifest = Schema.Struct({
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const decodeRootManifest = Schema.decodeUnknownOption(Schema.fromJsonString(RootManifest));

function readText(root: string, file: string): string {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return "";
  }
}

function hasShebang(root: string, file: string): boolean {
  try {
    const descriptor = openSync(join(root, file), "r");
    const head = Buffer.alloc(128);
    const read = readSync(descriptor, head, 0, head.length, 0);
    closeSync(descriptor);
    return SHEBANG.test(head.subarray(0, read).toString("utf8"));
  } catch {
    return false;
  }
}

function rootScripts(root: string): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(
      Option.match(decodeRootManifest(readText(root, "package.json")), {
        onNone: () => ({}),
        onSome: (manifest) => manifest.scripts ?? {},
      }),
    ),
  );
}

function exportsRecord(workspace: DiscoveredWorkspace): PackageExports {
  return Object.fromEntries(
    [...workspace.exports].map(([key, target]) => [
      key,
      target.kind === "files" ? target.files : [],
    ]),
  );
}

export function repoResolver(
  root: string,
  files: ReadonlyArray<string>,
  workspaces: ReadonlyArray<DiscoveredWorkspace>,
): Resolver {
  const tracked = new Set(files);
  const resolveTsconfig = tsconfigResolver(root);
  return createResolver(
    files,
    workspaces.map((workspace) => {
      const tsconfig = posix.join(workspace.dir, "tsconfig.json");
      const resolved = tracked.has(tsconfig) ? resolveTsconfig(tsconfig) : undefined;
      return {
        name: workspace.name,
        dir: workspace.dir,
        exports: exportsRecord(workspace),
        main: workspace.module ?? workspace.main,
        imports: Object.fromEntries(workspace.imports),
        paths: resolved === undefined || "error" in resolved ? undefined : resolved.paths,
      };
    }),
  );
}

function internal(resolution: ReadonlyArray<string> | "external"): ReadonlyArray<string> {
  return resolution === "external" ? [] : resolution;
}

type Linked = {
  readonly module: GraphModule;
  readonly paths: ReadonlyArray<string>;
  readonly links: ReadonlyArray<string>;
};

function found(hits: ReadonlyArray<string | undefined>): ReadonlyArray<string> {
  return hits.flatMap((hit) => (hit === undefined ? [] : [hit]));
}

function linkedOf(resolver: Resolver, { file, scan }: Scanned, reportable: boolean): Linked {
  const resolve = (specifier: string): ReadonlyArray<string> =>
    internal(resolver.specifier(file, specifier));
  const paths = found(scan.literals.map((value) => resolver.literal(file, value)));
  const edges: ReadonlyArray<GraphEdge> = [
    ...scan.references.map((reference) => ({
      files: resolve(reference.specifier),
      names: reference.names,
    })),
    ...scan.prefixes.map((prefix) => ({ files: resolver.under(file, prefix), names: [ALL_NAMES] })),
    ...scan.globs.map((pattern) => ({ files: resolver.glob(file, pattern), names: [ALL_NAMES] })),
    {
      files: found(scan.urls.map((value) => resolver.relative(file, value))),
      names: [ALL_NAMES],
    },
  ];
  const exports = scan.exports.map((entry) => {
    const from = entry.from === undefined ? [] : resolve(entry.from.specifier);
    return from.length === 0 || entry.from === undefined
      ? { name: entry.name, type: entry.type }
      : { name: entry.name, type: entry.type, from: { files: from, name: entry.from.name } };
  });
  const stars = scan.stars.map(resolve);
  return {
    module: { file, reportable, exports, stars, edges: [...edges, { files: paths, names: [] }] },
    paths,
    links: [
      ...edges.flatMap((edge) => edge.files),
      ...exports.flatMap((entry) => entry.from?.files ?? []),
      ...stars.flat(),
    ],
  };
}

function hint(entry: ScannedExport | undefined): string {
  return entry?.from !== undefined
    ? "remove it from the re-export"
    : entry?.local === true
      ? "drop the export keyword, since the file uses it"
      : "delete it, since nothing uses it";
}

export function checkDeadCode(
  root: string,
  config: StarshipConfig,
  options: CheckDeadCodeOptions = {},
): DeadCodeReport {
  const pack = packLayers(config).deadCode;
  const files = options.files ?? listRepoFiles(root);
  const workspaces = discoverWorkspaces(root).workspaces;
  const declared = new Set(
    compilePolicy(
      config,
      workspaces.map(({ name, dir }) => ({ name, dir })),
    ).workspaces.map((workspace) => workspace.dir),
  );
  const resolver = repoResolver(root, files, workspaces);
  const ignore = pack?.ignore ?? [];
  const reportable = (file: string): boolean => {
    const owner = resolver.workspaceOf(file);
    return (
      isSourceFile(file) &&
      owner !== undefined &&
      declared.has(owner) &&
      !isTestFile(file) &&
      !ignore.some((pattern) => matchGlobWithin(pattern, file))
    );
  };
  const sources = files.filter(
    (file) =>
      !file.split("/").includes("node_modules") &&
      (isModuleFile(file) || (!posix.basename(file).includes(".") && hasShebang(root, file))),
  );
  const scanned = sources.map((file) => ({ file, scan: scanModule(file, readText(root, file)) }));
  const linked = scanned.map((entry) => linkedOf(resolver, entry, reportable(entry.file)));
  const links = new Set(linked.flatMap((entry) => entry.links));
  const modules = linked.map((entry) => entry.module);
  const entries = deadCodeEntries({
    files,
    sources,
    workspaces,
    rootScripts: rootScripts(root),
    reportable,
    pathTargets: linked.flatMap((entry) => entry.paths).filter((path) => !links.has(path)),
    resolver,
    options: {
      entry: pack?.entry ?? [],
      ignore,
      packageExports: pack?.packageExports ?? "public",
    },
  });
  const graphWith = (seeds: ReadonlyArray<string>): DeadCodeGraph =>
    findDeadCode(modules, [...entries, ...seeds.map((file) => ({ file, public: true }))], {
      types: pack?.types ?? true,
    });
  const unseeded = graphWith([]);
  const unreached = new Set(unseeded.dead);
  const misnamed = findMisnamedTests({
    candidates: scanned.filter(({ file }) => unreached.has(file)),
    imported: links,
    deadWith: (seeds) => graphWith(seeds).dead,
  });
  const graph = misnamed.length === 0 ? unseeded : graphWith(misnamed);
  const openers = scanned.flatMap(({ file, scan }) => {
    const owner = resolver.workspaceOf(file);
    return scan.open && !isTestSupportFile(file) && owner !== undefined
      ? [[owner, file] as const]
      : [];
  });
  const open = new Map(openers);
  const openInProduction = new Map(openers.filter(([, file]) => !misnamed.includes(file)));
  const closed = (file: string, opened: ReadonlyMap<string, string>): boolean => {
    const owner = resolver.workspaceOf(file);
    return owner === undefined || !opened.has(owner);
  };
  const byFile = new Map(scanned.map(({ file, scan }) => [file, scan] as const));
  const waived = (rule: DeadCodeRuleId, file: string): DeadCodeWaiver | undefined =>
    (options.waivers ?? []).find(
      (waiver) => waiver.rule === rule && matchGlobWithin(waiver.path, file),
    );
  const finding = (rule: DeadCodeRuleId, file: string, detail: string): DeadCodeFinding => {
    const waiver = waived(rule, file);
    const base = { rule, file, detail, meta: DEADCODE_RULE_META[rule] };
    return waiver === undefined
      ? { level: "fail", ...base }
      : { level: "waived", ...base, sunset: waiver.sunset };
  };
  const unused =
    pack?.exports === false ? [] : graph.unused.filter((entry) => !isTestkitFile(entry.file));
  const reportableCount = modules.filter((module) => module.reportable).length;
  return {
    files: reportableCount,
    reachable: reportableCount - graph.dead.length - misnamed.length,
    unusedExports: unused.length,
    findings: [
      ...misnamed
        .filter((file) => closed(file, openInProduction))
        .map((file) => finding("starship/misnamed-test-file", file, misnamedTestDetail(file))),
      ...graph.dead
        .filter((file) => closed(file, open))
        .map((file) => finding("starship/dead-file", file, `${file} is reachable from no entry`)),
      ...unused.map((entry) =>
        finding(
          "starship/unused-export",
          entry.file,
          `${entry.file} exports ${entry.type ? "type " : ""}${entry.name}, which no reached module imports; ${hint(byFile.get(entry.file)?.exports.find((candidate) => candidate.name === entry.name))}`,
        ),
      ),
    ],
    notes: [...open].map(
      ([dir, file]) =>
        `${file} holds a non-literal import(), so deadcode reports no dead files in ${dir === "." ? "the root workspace" : dir}`,
    ),
  };
}
