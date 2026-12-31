import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join, posix } from "node:path";
import { Array, Function, Option, Record, Schema, String } from "effect";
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
import { forwardedImports, movableExports } from "./movable-exports.ts";
import type { Resolver } from "./resolve.ts";
import { createResolver } from "./resolve.ts";
import type { ScannedExport, ScannedModule } from "./scan.ts";
import { scanModule } from "./scan.ts";
import { findSharedSingleConsumers, sharedSingleConsumerDetail } from "./shared-consumers.ts";

export type DeadCodeWaiver = {
  readonly path: string;
  readonly rule: string;
  readonly sunset: string;
};

export type CheckDeadCodeOptions = {
  readonly files?: ReadonlyArray<string>;
  readonly waivers?: ReadonlyArray<DeadCodeWaiver>;
  readonly inScope?: (file: string) => boolean;
  readonly allowSingleUiConsumer?: ReadonlyArray<string>;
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
    Record.toEntries(
      Option.match(decodeRootManifest(readText(root, "package.json")), {
        onNone: () => ({}),
        onSome: (manifest) => manifest.scripts ?? {},
      }),
    ),
  );
}

function exportsRecord(workspace: DiscoveredWorkspace): PackageExports {
  return Record.fromEntries(
    Array.map([...workspace.exports], ([key, target]) => [
      key,
      target.kind === "files" ? target.files : [],
    ]),
  );
}

export const repoResolver: {
  (
    files: ReadonlyArray<string>,
    workspaces: ReadonlyArray<DiscoveredWorkspace>,
  ): (root: string) => Resolver;
  (
    root: string,
    files: ReadonlyArray<string>,
    workspaces: ReadonlyArray<DiscoveredWorkspace>,
  ): Resolver;
} = Function.dual(
  3,
  (
    root: string,
    files: ReadonlyArray<string>,
    workspaces: ReadonlyArray<DiscoveredWorkspace>,
  ): Resolver => {
    const tracked = new Set(files);
    const resolveTsconfig = tsconfigResolver(root);
    return createResolver(
      files,
      Array.map(workspaces, (workspace) => {
        const tsconfig = posix.join(workspace.dir, "tsconfig.json");
        const resolved = tracked.has(tsconfig) ? resolveTsconfig(tsconfig) : undefined;
        return {
          name: workspace.name,
          dir: workspace.dir,
          exports: exportsRecord(workspace),
          main: workspace.module ?? workspace.main,
          imports: Record.fromEntries(workspace.imports),
          paths: resolved === undefined || "error" in resolved ? undefined : resolved.paths,
        };
      }),
    );
  },
);

function internal(resolution: ReadonlyArray<string> | "external"): ReadonlyArray<string> {
  return resolution === "external" ? [] : resolution;
}

type Linked = {
  readonly module: GraphModule;
  readonly paths: ReadonlyArray<string>;
  readonly links: ReadonlyArray<string>;
};

function found(hits: ReadonlyArray<string | undefined>): ReadonlyArray<string> {
  return Array.flatMap(hits, (hit) => (hit === undefined ? [] : [hit]));
}

function linkedOf(resolver: Resolver, { file, scan }: Scanned, reportable: boolean): Linked {
  const resolve = (specifier: string): ReadonlyArray<string> =>
    internal(resolver.specifier(file, specifier));
  const paths = found(Array.map(scan.literals, (value) => resolver.literal(file, value)));
  const edges: ReadonlyArray<GraphEdge> = [
    ...Array.map(scan.references, (reference) => ({
      files: resolve(reference.specifier),
      names: reference.names,
    })),
    ...Array.map(scan.prefixes, (prefix) => ({
      files: resolver.under(file, prefix),
      names: [ALL_NAMES],
    })),
    ...Array.map(scan.globs, (pattern) => ({
      files: resolver.glob(file, pattern),
      names: [ALL_NAMES],
    })),
    {
      files: found(Array.map(scan.urls, (value) => resolver.relative(file, value))),
      names: [ALL_NAMES],
    },
  ];
  const exports = Array.map(scan.exports, (entry) => {
    const from = entry.from === undefined ? [] : resolve(entry.from.specifier);
    return from.length === 0 || entry.from === undefined
      ? { name: entry.name, type: entry.type }
      : { name: entry.name, type: entry.type, from: { files: from, name: entry.from.name } };
  });
  const stars = Array.map(scan.stars, resolve);
  return {
    module: { file, reportable, exports, stars, edges: [...edges, { files: paths, names: [] }] },
    paths,
    links: [
      ...Array.flatMap(edges, (edge) => edge.files),
      ...Array.flatMap(exports, (entry) => entry.from?.files ?? []),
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

export const checkDeadCode: {
  (config: StarshipConfig, options?: CheckDeadCodeOptions): (root: string) => DeadCodeReport;
  (root: string, config: StarshipConfig, options?: CheckDeadCodeOptions): DeadCodeReport;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (root: string, config: StarshipConfig, options: CheckDeadCodeOptions = {}): DeadCodeReport => {
    const pack = packLayers(config).deadCode;
    const checkUi = !Array.some(
      config.packs,
      (candidate) => candidate.pack === "thinShell" && candidate.checkUiBrowserPureModules === true,
    );
    const inScope = options.inScope ?? ((): boolean => true);
    const files = options.files ?? listRepoFiles(root);
    const workspaces = discoverWorkspaces(root).workspaces;
    const policy = compilePolicy(
      config,
      Array.map(workspaces, ({ name, dir }) => ({ name, dir })),
    );
    const declared = new Set(Array.map(policy.workspaces, (workspace) => workspace.dir));
    const resolver = repoResolver(root, files, workspaces);
    const ignore = pack?.ignore ?? [];
    const reportable = (file: string): boolean => {
      const owner = resolver.workspaceOf(file);
      return (
        isSourceFile(file) &&
        owner !== undefined &&
        declared.has(owner) &&
        !isTestFile(file) &&
        !Array.some(ignore, (pattern) => matchGlobWithin(pattern, file))
      );
    };
    const sources = Array.filter(
      files,
      (file) =>
        !String.split(file, "/").includes("node_modules") &&
        (isModuleFile(file) ||
          (!String.includes(".")(posix.basename(file)) && hasShebang(root, file))),
    );
    const scanned = Array.map(sources, (file) => ({
      file,
      scan: scanModule(file, readText(root, file)),
    }));
    const linked = Array.map(scanned, (entry) => linkedOf(resolver, entry, reportable(entry.file)));
    const links = new Set(Array.flatMap(linked, (entry) => entry.links));
    const modules = Array.map(linked, (entry) => entry.module);
    const entries = deadCodeEntries({
      files,
      sources,
      workspaces,
      rootScripts: rootScripts(root),
      reportable,
      pathTargets: Array.filter(
        Array.flatMap(linked, (entry) => entry.paths),
        (path) => !links.has(path),
      ),
      resolver,
      options: {
        entry: pack?.entry ?? [],
        ignore,
        packageExports: pack?.packageExports,
      },
    });
    const graphWith = (seeds: ReadonlyArray<string>): DeadCodeGraph =>
      findDeadCode(modules, [...entries, ...Array.map(seeds, (file) => ({ file, public: true }))], {
        types: pack?.types ?? true,
      });
    const unseeded = graphWith([]);
    const unreached = new Set(unseeded.dead);
    const misnamed = findMisnamedTests({
      candidates: Array.filter(scanned, ({ file }) => unreached.has(file)),
      imported: links,
      deadWith: (seeds) => graphWith(seeds).dead,
    });
    const graph = misnamed.length === 0 ? unseeded : graphWith(misnamed);
    const openers = Array.flatMap(scanned, ({ file, scan }) => {
      const owner = resolver.workspaceOf(file);
      return scan.open && !isTestSupportFile(file) && owner !== undefined
        ? [[owner, file] as const]
        : [];
    });
    const open = new Map(openers);
    const openInProduction = new Map(Array.filter(openers, ([, file]) => !misnamed.includes(file)));
    const closed = (file: string, opened: ReadonlyMap<string, string>): boolean => {
      const owner = resolver.workspaceOf(file);
      return owner === undefined || !opened.has(owner);
    };
    const byFile = new Map(Array.map(scanned, ({ file, scan }) => [file, scan] as const));
    const waived = (rule: DeadCodeRuleId, file: string): DeadCodeWaiver | undefined =>
      Option.getOrUndefined(
        Array.findFirst(
          options.waivers ?? [],
          (waiver) => waiver.rule === rule && matchGlobWithin(waiver.path, file),
        ),
      );
    const finding = (rule: DeadCodeRuleId, file: string, detail: string): DeadCodeFinding => {
      const waiver = waived(rule, file);
      const base = { rule, file, detail, meta: DEADCODE_RULE_META[rule] };
      return waiver === undefined
        ? { level: "fail", ...base }
        : { level: "waived", ...base, sunset: waiver.sunset };
    };
    const unused =
      pack?.exports === false
        ? []
        : Array.filter(graph.unused, ({ file }) => inScope(file) && !isTestkitFile(file));
    const dead = Array.filter(graph.dead, (file) => closed(file, open));
    const deadFiles = new Set(dead);
    const singleConsumers =
      pack?.exports === false
        ? []
        : findSharedSingleConsumers({
            modules: Array.filter(modules, ({ file }) => !deadFiles.has(file)),
            unused: graph.unused,
            workspaces: policy.workspaces,
            workspaceOf: resolver.workspaceOf,
            movable: (file) => movableExports({ file, text: readText(root, file) }),
            forwarded: (file) => forwardedImports({ file, text: readText(root, file) }),
            checkUi,
            allowSingleUiConsumer: options.allowSingleUiConsumer,
          });
    const reported = Array.filter(modules, ({ file, reportable }) => reportable && inScope(file));
    const unreachable = Array.filter([...graph.dead, ...misnamed], inScope);
    return {
      files: reported.length,
      reachable: reported.length - unreachable.length,
      unusedExports: unused.length,
      findings: [
        ...Array.map(
          Array.filter(misnamed, (file) => inScope(file) && closed(file, openInProduction)),
          (file) => finding("starship/misnamed-test-file", file, misnamedTestDetail(file)),
        ),
        ...Array.map(Array.filter(dead, inScope), (file) =>
          finding("starship/dead-file", file, `${file} is reachable from no entry`),
        ),
        ...Array.map(unused, (entry) =>
          finding(
            "starship/unused-export",
            entry.file,
            `${entry.file} exports ${entry.type ? "type " : ""}${entry.name}, which no reached module imports; ${hint(Array.findFirst(byFile.get(entry.file)?.exports ?? [], (candidate) => candidate.name === entry.name).pipe(Option.getOrUndefined))}`,
          ),
        ),
        ...Array.map(
          Array.filter(singleConsumers, ({ file }) => inScope(file)),
          (found) =>
            finding(
              "starship/shared-single-consumer",
              found.file,
              sharedSingleConsumerDetail(found),
            ),
        ),
      ],
      notes: Array.map(
        Array.filter([...open], ([, file]) => inScope(file)),
        ([dir, file]) =>
          `${file} holds a non-literal import(), so deadcode reports no dead files in ${dir === "." ? "the root workspace" : dir}`,
      ),
    };
  },
);
