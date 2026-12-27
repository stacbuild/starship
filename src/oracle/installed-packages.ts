import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Option, Schema } from "effect";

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
  new Map([...map.entries()].map(([key, values]) => [key, [...values].toSorted()]));

const splitResolution = (resolution: string): readonly [name: string, spec: string] | undefined => {
  const at = resolution.startsWith("@") ? resolution.indexOf("@", 1) : resolution.indexOf("@");
  if (at <= 0) {
    return undefined;
  }
  return [resolution.slice(0, at), resolution.slice(at + 1)];
};

const isNonVersionSpec = (spec: string): boolean => spec.includes(":") || spec.includes("/");

const collectPatchesFrom = (
  root: string,
  entries: Readonly<Record<string, string>> | undefined,
  seen: Set<string>,
  target: Array<PatchRecord>,
): void => {
  if (entries === undefined) {
    return;
  }
  for (const [key, path] of Object.entries(entries)) {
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
  for (const tuple of Object.values(packages)) {
    const resolution = typeof tuple[0] === "string" ? tuple[0] : "";
    const parsed = splitResolution(resolution);
    if (parsed === undefined) {
      continue;
    }
    const [name, spec] = parsed;
    if (spec.startsWith("workspace:")) {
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

export const dependencyContext = (roots: ReadonlyArray<string>): DependencyContext => {
  const canonicalRoots = [...new Set(roots.map(canonicalPath))];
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
    patches: patches.toSorted((a, b) => a.key.localeCompare(b.key) || a.path.localeCompare(b.path)),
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

export const extendDependencyContext = (
  base: DependencyContext,
  extraRoot: string,
): DependencyContext => {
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
    patches: patches.toSorted((a, b) => a.key.localeCompare(b.key) || a.path.localeCompare(b.path)),
    lockByExact: mergeSetMaps(base.lockByExact, extra.lockByExact),
    lockByNonVersion: mergeSetMaps(base.lockByNonVersion, extra.lockByNonVersion),
  };
};

export const resolvePackageDirectory = (depName: string, fromDir: string): string | undefined => {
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
};

const packageSeedOf = (path: string): readonly [directory: string, fallbackName: string] => {
  const index = path.lastIndexOf(INSTALLED);
  if (index < 0) {
    const canonical = canonicalPath(path);
    return [canonical, basename(canonical)];
  }
  const start = index + INSTALLED.length;
  const [scope = "", unscoped = ""] = path.slice(start).split("/");
  const name = scope.startsWith("@") ? `${scope}/${unscoped}` : scope;
  return [canonicalPath(`${path.slice(0, start)}${name}`), name];
};

const ISOLATED_STORE = /\/(?:\.bun|\.pnpm)\//;

const isolatedSiblingNodeModules = (pkgDir: string): string | undefined => {
  const index = pkgDir.lastIndexOf(INSTALLED);
  if (index < 0) {
    return undefined;
  }
  return ISOLATED_STORE.test(pkgDir.slice(0, index))
    ? pkgDir.slice(0, index + INSTALLED.length)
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
  return patchKey === exact || patchKey.startsWith(`${exact}(`);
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
  context.patches
    .filter(({ key }) => matchesPatch(key, name, version))
    .map(({ key, path, digest }) => `${key}=${path}:${digest}`);

export const packageIdentity = (
  directory: string,
  context: DependencyContext,
  fallbackName = basename(directory),
): string => {
  const manifest = Option.getOrUndefined(decodeManifest(readText(join(directory, "package.json"))));
  const name = manifest?.name ?? fallbackName;
  const version = manifest?.version ?? "";
  return JSON.stringify([
    name,
    version,
    lockEntriesFor(context, name, version),
    patchEntriesFor(context, name, version),
  ]);
};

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
  for (const depName of Object.keys(manifest.dependencies ?? {})) {
    if (SKIPPED_DEPENDENCIES.has(depName)) {
      continue;
    }
    const resolved = resolvePackageDirectory(depName, directory);
    if (resolved !== undefined) {
      items.push({ directory: resolved, fallbackName: depName, viaOptional: false });
    }
  }
  for (const depName of Object.keys(manifest.optionalDependencies ?? {})) {
    if (SKIPPED_DEPENDENCIES.has(depName)) {
      continue;
    }
    const resolved = resolvePackageDirectory(depName, directory);
    if (resolved !== undefined) {
      items.push({ directory: resolved, fallbackName: depName, viaOptional: true });
    }
  }
  for (const depName of Object.keys(manifest.peerDependencies ?? {})) {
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

export const resolvedPackageClosure = (
  seeds: Iterable<string>,
  options: ClosureOptions,
): ReadonlyArray<string> => {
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
      JSON.stringify([
        name,
        version,
        lockEntriesFor(context, name, version),
        patchEntriesFor(context, name, version),
      ]),
    );
    if (manifest !== undefined) {
      queue.push(...outgoingEdges(item.directory, manifest, options));
    }
  }

  return [...fingerprints].toSorted();
};
