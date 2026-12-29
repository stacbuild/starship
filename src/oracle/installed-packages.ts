import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Array, Function, Option, Order, Record, Result, Schema, String } from "effect";

const INSTALLED = "/node_modules/";
const SKIPPED_DEPENDENCIES: ReadonlySet<string> = new Set(["vitest"]);

const PeerMeta = Schema.Struct({
  optional: Schema.optionalKey(Schema.Boolean),
});

const PackageManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(Schema.String),
    os: Schema.optionalKey(Schema.Unknown),
    cpu: Schema.optionalKey(Schema.Unknown),
    dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    optionalDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    peerDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    peerDependenciesMeta: Schema.optionalKey(Schema.Record(Schema.String, PeerMeta)),
  }),
);

type PackageManifest = typeof PackageManifest.Type;

const RootPatches = Schema.fromJsonString(
  Schema.Struct({
    patchedDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    pnpm: Schema.optionalKey(
      Schema.Struct({
        patchedDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      }),
    ),
  }),
);

const BunLock = Schema.Struct({
  packages: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.Unknown))),
  patchedDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const decodeManifest = Schema.decodeUnknownOption(PackageManifest);
const decodeRootPatches = Schema.decodeUnknownOption(RootPatches);
const decodeBunLock = Schema.decodeUnknownOption(BunLock);

type PatchRecord = {
  readonly key: string;
  readonly path: string;
  readonly digest: string;
};

export type DependencyContext = {
  readonly roots: ReadonlyArray<string>;
  readonly patches: ReadonlyArray<PatchRecord>;
  readonly lockByExact: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly lockByNonVersion: ReadonlyMap<string, ReadonlyArray<string>>;
};

type ClosureOptions = {
  readonly context: DependencyContext;
  readonly platformIndependent?: boolean;
  readonly extraSearchDirs?: ReadonlyArray<string>;
  readonly skipDirectories?: ReadonlySet<string>;
  readonly allowOptionalPeers?: ReadonlySet<string>;
  readonly onVisit?: (directory: string) => void;
};

const sha256Bytes = (bytes: Uint8Array): string => {
  const hash = new Bun.CryptoHasher("sha256");
  hash.update(bytes);
  return hash.digest("hex");
};

const readText = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const fileDigest = (path: string): string => {
  try {
    return sha256Bytes(readFileSync(path));
  } catch {
    return "missing";
  }
};

const canonicalPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const addToSetMap = (map: Map<string, Set<string>>, key: string, value: string): void => {
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, new Set([value]));
  } else {
    existing.add(value);
  }
};

const freezeSetMap = (map: Map<string, Set<string>>): ReadonlyMap<string, ReadonlyArray<string>> =>
  new Map(
    Array.map([...map.entries()], ([key, values]) => [key, Array.sort([...values], Order.String)]),
  );

const splitResolution = (resolution: string): readonly [name: string, spec: string] | undefined => {
  const at = String.startsWith("@")(resolution)
    ? String.indexOf("@")(String.slice(1)(resolution)).pipe(
        Option.map((index) => index + 1),
        Option.getOrElse(() => -1),
      )
    : Option.getOrElse(String.indexOf("@")(resolution), () => -1);
  if (at <= 0) {
    return undefined;
  }
  return [String.slice(0, at)(resolution), String.slice(at + 1)(resolution)];
};

const isNonVersionSpec = (spec: string): boolean =>
  String.includes(":")(spec) || String.includes("/")(spec);

const collectPatchesFrom = (
  root: string,
  entries: Readonly<Record<string, string>> | undefined,
  seen: Set<string>,
  target: Array<PatchRecord>,
): void => {
  if (entries === undefined) {
    return;
  }
  for (const [key, path] of Record.toEntries(entries)) {
    const id = `${root}\0${key}\0${path}`;
    if (!seen.has(id)) {
      seen.add(id);
      target.push({ key, path, digest: fileDigest(join(root, path)) });
    }
  }
};

const parseBunLock = (root: string): typeof BunLock.Type | undefined => {
  const path = join(root, "bun.lock");
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    return Option.getOrUndefined(decodeBunLock(Bun.JSONC.parse(readFileSync(path, "utf8"))));
  } catch {
    return undefined;
  }
};

const collectLockPackages = (
  packages: Readonly<Record<string, ReadonlyArray<unknown>>> | undefined,
  byExact: Map<string, Set<string>>,
  byNonVersion: Map<string, Set<string>>,
): void => {
  if (packages === undefined) {
    return;
  }
  for (const tuple of Record.values(packages)) {
    const resolution = typeof tuple[0] === "string" ? tuple[0] : "";
    const parsed = splitResolution(resolution);
    if (parsed === undefined) {
      continue;
    }
    const [name, spec] = parsed;
    if (String.startsWith("workspace:")(spec)) {
      continue;
    }
    const integrity = typeof tuple[3] === "string" ? tuple[3] : "";
    const entry = integrity === "" ? resolution : `${resolution}#${integrity}`;
    addToSetMap(byExact, `${name}@${spec}`, entry);
    if (isNonVersionSpec(spec)) {
      addToSetMap(byNonVersion, name, entry);
    }
  }
};

const byPatchOrder: Order.Order<PatchRecord> = Order.make((a, b) => {
  const byKey = String.localeCompare(b.key)(a.key);
  return byKey !== 0 ? byKey : String.localeCompare(b.path)(a.path);
});

export const dependencyContext = (roots: ReadonlyArray<string>): DependencyContext => {
  const canonicalRoots = [...new Set(Array.map(roots, canonicalPath))];
  const patches: Array<PatchRecord> = [];
  const seenPatches = new Set<string>();
  const byExact = new Map<string, Set<string>>();
  const byNonVersion = new Map<string, Set<string>>();

  for (const root of canonicalRoots) {
    const rootManifest = Option.getOrUndefined(
      decodeRootPatches(readText(join(root, "package.json"))),
    );
    collectPatchesFrom(root, rootManifest?.patchedDependencies, seenPatches, patches);
    collectPatchesFrom(root, rootManifest?.pnpm?.patchedDependencies, seenPatches, patches);

    const lock = parseBunLock(root);
    collectPatchesFrom(root, lock?.patchedDependencies, seenPatches, patches);
    collectLockPackages(lock?.packages, byExact, byNonVersion);
  }

  return {
    roots: canonicalRoots,
    patches: Array.sort(patches, byPatchOrder),
    lockByExact: freezeSetMap(byExact),
    lockByNonVersion: freezeSetMap(byNonVersion),
  };
};

const mergeSetMaps = (
  first: ReadonlyMap<string, ReadonlyArray<string>>,
  second: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const merged = new Map<string, Set<string>>();
  for (const map of [first, second]) {
    for (const [key, values] of map) {
      for (const value of values) {
        addToSetMap(merged, key, value);
      }
    }
  }
  return freezeSetMap(merged);
};

export const extendDependencyContext: {
  (extraRoot: string): (base: DependencyContext) => DependencyContext;
  (base: DependencyContext, extraRoot: string): DependencyContext;
} = Function.dual(2, (base: DependencyContext, extraRoot: string): DependencyContext => {
  const canonical = canonicalPath(extraRoot);
  if (base.roots.includes(canonical)) {
    return base;
  }
  const extra = dependencyContext([canonical]);
  const seen = new Set<string>();
  const patches: Array<PatchRecord> = [];
  for (const patch of [...base.patches, ...extra.patches]) {
    const id = `${patch.key}\0${patch.path}\0${patch.digest}`;
    if (!seen.has(id)) {
      seen.add(id);
      patches.push(patch);
    }
  }
  return {
    roots: [...base.roots, canonical],
    patches: Array.sort(patches, byPatchOrder),
    lockByExact: mergeSetMaps(base.lockByExact, extra.lockByExact),
    lockByNonVersion: mergeSetMaps(base.lockByNonVersion, extra.lockByNonVersion),
  };
});

export const resolvePackageDirectory: {
  (fromDir: string): (depName: string) => string | undefined;
  (depName: string, fromDir: string): string | undefined;
} = Function.dual(2, (depName: string, fromDir: string): string | undefined => {
  let current = fromDir;
  for (;;) {
    const candidate = join(current, "node_modules", depName);
    if (existsSync(join(candidate, "package.json"))) {
      return canonicalPath(candidate);
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
});

const packageSeedOf = (path: string): readonly [directory: string, fallbackName: string] => {
  const index = Option.getOrElse(String.lastIndexOf(INSTALLED)(path), () => -1);
  if (index < 0) {
    const canonical = canonicalPath(path);
    return [canonical, basename(canonical)];
  }
  const start = index + INSTALLED.length;
  const [scope = "", unscoped = ""] = String.split(String.slice(start)(path), "/");
  const name = String.startsWith("@")(scope) ? `${scope}/${unscoped}` : scope;
  return [canonicalPath(`${String.slice(0, start)(path)}${name}`), name];
};

const ISOLATED_STORE = /\/(?:\.bun|\.pnpm)\//;

const isolatedSiblingNodeModules = (pkgDir: string): string | undefined => {
  const index = Option.getOrElse(String.lastIndexOf(INSTALLED)(pkgDir), () => -1);
  if (index < 0) {
    return undefined;
  }
  return ISOLATED_STORE.test(String.slice(0, index)(pkgDir))
    ? String.slice(0, index + INSTALLED.length)(pkgDir)
    : undefined;
};

const resolveOptionalPeer = (
  depName: string,
  pkgDir: string,
  options: ClosureOptions,
): string | undefined => {
  const nested = join(pkgDir, "node_modules", depName);
  if (existsSync(join(nested, "package.json"))) {
    return canonicalPath(nested);
  }
  const isolated = isolatedSiblingNodeModules(pkgDir);
  if (isolated !== undefined) {
    const sibling = join(isolated, depName);
    if (existsSync(join(sibling, "package.json"))) {
      return canonicalPath(sibling);
    }
    return undefined;
  }
  if (options.allowOptionalPeers?.has(depName) !== true) {
    return undefined;
  }
  return resolvePeer(depName, pkgDir, options.extraSearchDirs);
};

const resolvePeer = (
  depName: string,
  pkgDir: string,
  extraSearchDirs: ReadonlyArray<string> | undefined,
): string | undefined => {
  const direct = resolvePackageDirectory(depName, pkgDir);
  if (direct !== undefined) {
    return direct;
  }
  for (const dir of extraSearchDirs ?? []) {
    const found = resolvePackageDirectory(depName, dir);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};

const matchesPatch = (patchKey: string, name: string, version: string): boolean => {
  if (patchKey === name) {
    return true;
  }
  if (version === "") {
    return false;
  }
  const exact = `${name}@${version}`;
  return patchKey === exact || String.startsWith(`${exact}(`)(patchKey);
};

const lockEntriesFor = (
  context: DependencyContext,
  name: string,
  version: string,
): ReadonlyArray<string> => {
  const exact = version === "" ? undefined : context.lockByExact.get(`${name}@${version}`);
  if (exact !== undefined && exact.length > 0) {
    return exact;
  }
  return context.lockByNonVersion.get(name) ?? [];
};

const patchEntriesFor = (
  context: DependencyContext,
  name: string,
  version: string,
): ReadonlyArray<string> =>
  Array.map(
    Array.filter(context.patches, ({ key }) => matchesPatch(key, name, version)),
    ({ key, path, digest }) => `${key}=${path}:${digest}`,
  );

export const packageIdentity: {
  (context: DependencyContext, fallbackName?: string): (directory: string) => string;
  (directory: string, context: DependencyContext, fallbackName?: string): string;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (
    directory: string,
    context: DependencyContext,
    fallbackName: string = basename(directory),
  ): string => {
    const manifest = Option.getOrUndefined(
      decodeManifest(readText(join(directory, "package.json"))),
    );
    const name = manifest?.name ?? fallbackName;
    const version = manifest?.version ?? "";
    return Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([
        name,
        version,
        lockEntriesFor(context, name, version),
        patchEntriesFor(context, name, version),
      ]),
    );
  },
);

const readPackageManifest = (directory: string): PackageManifest | undefined =>
  Option.getOrUndefined(decodeManifest(readText(join(directory, "package.json"))));

type QueueItem = {
  readonly directory: string;
  readonly fallbackName: string;
  readonly viaOptional: boolean;
};

const outgoingEdges = (
  directory: string,
  manifest: PackageManifest,
  options: ClosureOptions,
): ReadonlyArray<QueueItem> => {
  const items: Array<QueueItem> = [];
  for (const depName of Record.keys(manifest.dependencies ?? {})) {
    if (SKIPPED_DEPENDENCIES.has(depName)) {
      continue;
    }
    const resolved = resolvePackageDirectory(depName, directory);
    if (resolved !== undefined) {
      items.push({ directory: resolved, fallbackName: depName, viaOptional: false });
    }
  }
  for (const depName of Record.keys(manifest.optionalDependencies ?? {})) {
    if (SKIPPED_DEPENDENCIES.has(depName)) {
      continue;
    }
    const resolved = resolvePackageDirectory(depName, directory);
    if (resolved !== undefined) {
      items.push({ directory: resolved, fallbackName: depName, viaOptional: true });
    }
  }
  for (const depName of Record.keys(manifest.peerDependencies ?? {})) {
    if (SKIPPED_DEPENDENCIES.has(depName)) {
      continue;
    }
    const isOptional = manifest.peerDependenciesMeta?.[depName]?.optional === true;
    const resolved = isOptional
      ? resolveOptionalPeer(depName, directory, options)
      : resolvePeer(depName, directory, options.extraSearchDirs);
    if (resolved !== undefined) {
      items.push({ directory: resolved, fallbackName: depName, viaOptional: isOptional });
    }
  }
  return items;
};

export const resolvedPackageClosure: {
  (options: ClosureOptions): (seeds: Iterable<string>) => ReadonlyArray<string>;
  (seeds: Iterable<string>, options: ClosureOptions): ReadonlyArray<string>;
} = Function.dual(2, (seeds: Iterable<string>, options: ClosureOptions): ReadonlyArray<string> => {
  const { context, platformIndependent = false, skipDirectories } = options;
  const visited = new Set<string>();
  const fingerprints = new Set<string>();
  const queue: Array<QueueItem> = [];

  for (const seed of seeds) {
    const [directory, fallbackName] = packageSeedOf(seed);
    queue.push({ directory, fallbackName, viaOptional: false });
  }

  for (let index = 0; index < queue.length; index++) {
    const item = queue[index];
    if (item === undefined || visited.has(item.directory)) {
      continue;
    }
    if (skipDirectories?.has(item.directory) === true) {
      visited.add(item.directory);
      continue;
    }
    const manifest = readPackageManifest(item.directory);
    if (
      item.viaOptional &&
      platformIndependent &&
      (manifest?.os !== undefined || manifest?.cpu !== undefined)
    ) {
      continue;
    }
    visited.add(item.directory);
    options.onVisit?.(item.directory);
    const name = manifest?.name ?? item.fallbackName;
    const version = manifest?.version ?? "";
    fingerprints.add(
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([
          name,
          version,
          lockEntriesFor(context, name, version),
          patchEntriesFor(context, name, version),
        ]),
      ),
    );
    if (manifest !== undefined) {
      queue.push(...outgoingEdges(item.directory, manifest, options));
    }
  }

  return Array.sort([...fingerprints], Order.String);
});
