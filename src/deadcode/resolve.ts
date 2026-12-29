import { Array, Function, Option, Order, Record, String } from "effect";
import { posix } from "node:path";
import type { PackageExports } from "../core/index.ts";
import { exportTargets, packageNameOf } from "../core/index.ts";
import { ownerDir } from "../dag/index.ts";
import type { TsconfigPaths } from "../tsconfig/index.ts";

type ResolverWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly exports: PackageExports;
  readonly main: string | undefined;
  readonly imports: PackageExports;
  readonly paths: TsconfigPaths | undefined;
};

type Resolution = ReadonlyArray<string> | "external";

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
  const clean = String.startsWith("./")(joined)
    ? String.slice(2)(joined)
    : joined === "."
      ? ""
      : joined;
  return String.startsWith("../")(clean) || clean === ".." || String.startsWith("/")(clean)
    ? undefined
    : clean;
}

function stripQuery(specifier: string): string {
  const query = Option.getOrElse(String.indexOf("?")(specifier), () => -1);
  return query === -1 ? specifier : String.slice(0, query)(specifier);
}

function isRelative(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    String.startsWith("./")(specifier) ||
    String.startsWith("../")(specifier)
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
  const patterns = Array.sort(
    Array.flatMap(Record.toEntries(mappings), ([key, values]) => {
      const star = Option.getOrElse(String.indexOf("*")(key), () => -1);
      const prefix = String.slice(0, star)(key);
      const suffix = String.slice(star + 1)(key);
      return star !== -1 &&
        specifier.length >= prefix.length + suffix.length &&
        String.startsWith(prefix)(specifier) &&
        String.endsWith(suffix)(specifier)
        ? [
            {
              prefix,
              values,
              middle: String.slice(prefix.length, specifier.length - suffix.length)(specifier),
            },
          ]
        : [];
    }),
    Order.mapInput(Order.Number, (entry: { readonly prefix: string }) => -entry.prefix.length),
  );
  const best = patterns[0];
  return best === undefined
    ? undefined
    : Array.map(best.values, (value) => String.replaceAll("*", best.middle)(value));
}

export const createResolver: {
  (workspaces: ReadonlyArray<ResolverWorkspace>): (files: ReadonlyArray<string>) => Resolver;
  (files: ReadonlyArray<string>, workspaces: ReadonlyArray<ResolverWorkspace>): Resolver;
} = Function.dual(
  2,
  (files: ReadonlyArray<string>, workspaces: ReadonlyArray<ResolverWorkspace>): Resolver => {
    const tracked = new Set(files);
    const dirs = Array.map(workspaces, (workspace) => workspace.dir);
    const owners = new Map(Array.map(files, (file) => [file, ownerDir(dirs, file)] as const));
    const byName = new Map(
      Array.map(workspaces, (workspace) => [workspace.name, workspace] as const),
    );
    const byDir = new Map(
      Array.map(workspaces, (workspace) => [workspace.dir, workspace] as const),
    );
    const imports = new Map(
      Array.map(
        workspaces,
        (workspace) =>
          [
            workspace.dir,
            Record.fromEntries(
              Array.map(Record.toEntries(workspace.imports), ([key, targets]) => [
                `.${String.slice(1)(key)}`,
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
      const stem = String.slice(0, clean.length - extension.length)(clean);
      return Option.getOrUndefined(
        Array.findFirst(
          [
            clean,
            ...Array.map(SWAPS.get(extension) ?? [], (swap) => `${stem}${swap}`),
            ...Array.map(EXTENSIONS, (suffix) => `${clean}${suffix}`),
            ...Array.map(EXTENSIONS, (suffix) =>
              clean === "" ? `index${suffix}` : `${clean}/index${suffix}`,
            ),
          ],
          (candidate) => tracked.has(candidate),
        ),
      );
    };

    const within = (dir: string, targets: ReadonlyArray<string>): ReadonlyArray<string> =>
      Array.flatMap(targets, (target) => {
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
      if (String.startsWith("/")(spec)) {
        return [];
      }
      const own = byDir.get(workspaceOf(from) ?? "");
      const ownImports = own === undefined ? {} : (imports.get(own.dir) ?? {});
      if (String.startsWith("#")(spec)) {
        return own === undefined || Record.keys(ownImports).length === 0
          ? "external"
          : within(own.dir, exportTargets(ownImports, undefined, String.slice(1)(spec)));
      }
      const mapped = own?.paths === undefined ? undefined : mappedTargets(own.paths.mappings, spec);
      const base = own?.paths?.base;
      if (mapped !== undefined && base !== undefined) {
        const hits = Array.flatMap(mapped, (target) => {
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
            Array.map(
              exportTargets(workspace.exports, workspace.main, String.slice(name.length)(spec)),
              (target) => (isRelative(target) ? target : `./${target}`),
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
      const direct = Option.getOrUndefined(
        Array.findFirst(
          Array.map(candidates, (candidate) => normalized(candidate)),
          (candidate) => candidate !== undefined && tracked.has(candidate),
        ),
      );
      const named = String.includes("/")(value)
        ? undefined
        : byBasename.get(`${dir ?? ""}\0${value}`);
      const hit = direct ?? (named?.length === 1 ? named[0] : undefined);
      return hit === from ? undefined : hit;
    };

    const under = (from: string, prefix: string): ReadonlyArray<string> => {
      const start = normalized(posix.join(posix.dirname(from), prefix));
      return start === undefined
        ? []
        : Array.filter(
            files,
            (candidate) => candidate !== from && String.startsWith(start)(candidate),
          );
    };

    const glob = (from: string, pattern: string): ReadonlyArray<string> => {
      const dir = workspaceOf(from) ?? ".";
      const anchored = String.startsWith("/")(pattern)
        ? normalized(posix.join(dir, String.slice(1)(pattern)))
        : normalized(posix.join(posix.dirname(from), pattern));
      if (anchored === undefined || String.startsWith("!")(pattern)) {
        return [];
      }
      const matcher = new Bun.Glob(anchored);
      return Array.filter(files, (candidate) => candidate !== from && matcher.match(candidate));
    };

    return { workspaceOf, file, specifier, literal, relative, under, glob };
  },
);
