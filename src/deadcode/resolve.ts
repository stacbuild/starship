import { posix } from "node:path";
import type { PackageExports } from "../core/index.ts";
import { exportTargets, packageNameOf } from "../core/index.ts";
import { ownerDir } from "../dag/index.ts";
import type { TsconfigPaths } from "../tsconfig/index.ts";

export type ResolverWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly exports: PackageExports;
  readonly main: string | undefined;
  readonly imports: PackageExports;
  readonly paths: TsconfigPaths | undefined;
};

export type Resolution = ReadonlyArray<string> | "external";

export type Resolver = {
  readonly workspaceOf: (file: string) => string | undefined;
  readonly file: (path: string) => string | undefined;
  readonly specifier: (from: string, specifier: string) => Resolution;
  readonly literal: (from: string, value: string) => string | undefined;
  readonly relative: (from: string, value: string) => string | undefined;
  readonly under: (from: string, prefix: string) => ReadonlyArray<string>;
  readonly glob: (from: string, pattern: string) => ReadonlyArray<string>;
};

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".d.ts"];

const SWAPS: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  [".js", [".ts", ".tsx"]],
  [".jsx", [".tsx"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);

function normalized(path: string): string | undefined {
  const joined = posix.normalize(path);
  const clean = joined.startsWith("./") ? joined.slice(2) : joined === "." ? "" : joined;
  return clean.startsWith("../") || clean === ".." || clean.startsWith("/") ? undefined : clean;
}

function stripQuery(specifier: string): string {
  const query = specifier.indexOf("?");
  return query === -1 ? specifier : specifier.slice(0, query);
}

function isRelative(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function mappedTargets(
  mappings: Readonly<Record<string, ReadonlyArray<string>>>,
  specifier: string,
): ReadonlyArray<string> | undefined {
  const exact = mappings[specifier];
  if (exact !== undefined) {
    return exact;
  }
  const patterns = Object.entries(mappings)
    .flatMap(([key, values]) => {
      const star = key.indexOf("*");
      const prefix = key.slice(0, star);
      const suffix = key.slice(star + 1);
      return star !== -1 &&
        specifier.length >= prefix.length + suffix.length &&
        specifier.startsWith(prefix) &&
        specifier.endsWith(suffix)
        ? [
            {
              prefix,
              values,
              middle: specifier.slice(prefix.length, specifier.length - suffix.length),
            },
          ]
        : [];
    })
    .toSorted((a, b) => b.prefix.length - a.prefix.length);
  const best = patterns[0];
  return best?.values.map((value) => value.replaceAll("*", best.middle));
}

export function createResolver(
  files: ReadonlyArray<string>,
  workspaces: ReadonlyArray<ResolverWorkspace>,
): Resolver {
  const tracked = new Set(files);
  const dirs = workspaces.map((workspace) => workspace.dir);
  const owners = new Map(files.map((file) => [file, ownerDir(dirs, file)] as const));
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace] as const));
  const byDir = new Map(workspaces.map((workspace) => [workspace.dir, workspace] as const));
  const imports = new Map(
    workspaces.map(
      (workspace) =>
        [
          workspace.dir,
          Object.fromEntries(
            Object.entries(workspace.imports).map(([key, targets]) => [
              `.${key.slice(1)}`,
              targets,
            ]),
          ),
        ] as const,
    ),
  );
  const byBasename = new Map<string, Array<string>>();
  for (const file of files) {
    const key = `${owners.get(file) ?? ""}\0${posix.basename(file)}`;
    const list = byBasename.get(key) ?? [];
    list.push(file);
    byBasename.set(key, list);
  }

  const workspaceOf = (file: string): string | undefined =>
    owners.has(file) ? owners.get(file) : ownerDir(dirs, file);

  const file = (path: string): string | undefined => {
    const clean = normalized(stripQuery(path));
    if (clean === undefined) {
      return undefined;
    }
    const extension = posix.extname(clean);
    const stem = clean.slice(0, clean.length - extension.length);
    return [
      clean,
      ...(SWAPS.get(extension) ?? []).map((swap) => `${stem}${swap}`),
      ...EXTENSIONS.map((suffix) => `${clean}${suffix}`),
      ...EXTENSIONS.map((suffix) => (clean === "" ? `index${suffix}` : `${clean}/index${suffix}`)),
    ].find((candidate) => tracked.has(candidate));
  };

  const within = (dir: string, targets: ReadonlyArray<string>): ReadonlyArray<string> =>
    targets.flatMap((target) => {
      const hit = isRelative(target) ? file(posix.join(dir, target)) : undefined;
      return hit === undefined ? [] : [hit];
    });

  const relative = (from: string, value: string): string | undefined =>
    file(posix.join(posix.dirname(from), value));

  const specifier = (from: string, raw: string): Resolution => {
    const spec = stripQuery(raw);
    if (isRelative(spec)) {
      const hit = relative(from, spec);
      return hit === undefined ? [] : [hit];
    }
    if (spec.startsWith("/")) {
      return [];
    }
    const own = byDir.get(workspaceOf(from) ?? "");
    const ownImports = own === undefined ? {} : (imports.get(own.dir) ?? {});
    if (spec.startsWith("#")) {
      return own === undefined || Object.keys(ownImports).length === 0
        ? "external"
        : within(own.dir, exportTargets(ownImports, undefined, spec.slice(1)));
    }
    const mapped = own?.paths === undefined ? undefined : mappedTargets(own.paths.mappings, spec);
    const base = own?.paths?.base;
    if (mapped !== undefined && base !== undefined) {
      const hits = mapped.flatMap((target) => {
        const hit = file(posix.join(base, target));
        return hit === undefined ? [] : [hit];
      });
      if (hits.length > 0) {
        return hits;
      }
    }
    const name = packageNameOf(spec);
    const workspace = byName.get(name);
    return workspace === undefined
      ? "external"
      : within(
          workspace.dir,
          exportTargets(workspace.exports, workspace.main, spec.slice(name.length)).map((target) =>
            isRelative(target) ? target : `./${target}`,
          ),
        );
  };

  const literal = (from: string, value: string): string | undefined => {
    const dir = workspaceOf(from);
    const candidates = [
      posix.join(posix.dirname(from), value),
      ...(dir === undefined ? [] : [posix.join(dir, value)]),
      value,
    ];
    const direct = candidates
      .map((candidate) => normalized(candidate))
      .find((candidate) => candidate !== undefined && tracked.has(candidate));
    const named = value.includes("/") ? undefined : byBasename.get(`${dir ?? ""}\0${value}`);
    const hit = direct ?? (named?.length === 1 ? named[0] : undefined);
    return hit === from ? undefined : hit;
  };

  const under = (from: string, prefix: string): ReadonlyArray<string> => {
    const start = normalized(posix.join(posix.dirname(from), prefix));
    return start === undefined
      ? []
      : files.filter((candidate) => candidate !== from && candidate.startsWith(start));
  };

  const glob = (from: string, pattern: string): ReadonlyArray<string> => {
    const dir = workspaceOf(from) ?? ".";
    const anchored = pattern.startsWith("/")
      ? normalized(posix.join(dir, pattern.slice(1)))
      : normalized(posix.join(posix.dirname(from), pattern));
    if (anchored === undefined || pattern.startsWith("!")) {
      return [];
    }
    const matcher = new Bun.Glob(anchored);
    return files.filter((candidate) => candidate !== from && matcher.match(candidate));
  };

  return { workspaceOf, file, specifier, literal, relative, under, glob };
}
