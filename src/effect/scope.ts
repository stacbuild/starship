import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Option, Predicate, Schema } from "effect";

const EffectWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: Schema.String,
  db: Schema.optionalKey(Schema.String),
});

export type EffectWorkspace = typeof EffectWorkspace.Type;

const ScopeOptions = Schema.Struct({
  root: Schema.String,
  workspaces: Schema.Array(EffectWorkspace),
  hosts: Schema.optionalKey(Schema.Array(Schema.String)),
  deterministicKinds: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type ScopeOptions = typeof ScopeOptions.Type;

export const SCOPE_OPTION_SCHEMA = {
  type: "object",
  properties: {
    root: { type: "string" },
    workspaces: { type: "array", items: { type: "object" } },
    hosts: { type: "array", items: { type: "string" } },
    deterministicKinds: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

export const DEFAULT_DETERMINISTIC_KINDS: ReadonlyArray<string> = ["domain", "shared"];

const decodeScope = Schema.decodeUnknownOption(ScopeOptions);

const decoded = new WeakMap<object, ScopeOptions | undefined>();

const canonicalDirs = new Map<string, string>();

function canonicalDir(dir: string): string {
  const cached = canonicalDirs.get(dir);
  if (cached !== undefined) {
    return cached;
  }
  let canonical: string;
  try {
    canonical = realpathSync(dir);
  } catch {
    const parent = dirname(dir);
    canonical = parent === dir ? dir : join(canonicalDir(parent), basename(dir));
  }
  canonicalDirs.set(dir, canonical);
  return canonical;
}

export function scopeOptions(
  options: ReadonlyArray<unknown> | undefined,
): ScopeOptions | undefined {
  const first = options?.[0];
  if (!Predicate.isObject(first)) {
    return undefined;
  }
  if (!decoded.has(first)) {
    decoded.set(first, Option.getOrUndefined(decodeScope(first)));
  }
  return decoded.get(first);
}

export function workspaceOf(scope: ScopeOptions, filename: string): EffectWorkspace | undefined {
  if (filename.length === 0 || filename === "<input>") {
    return undefined;
  }
  const absolute = resolve(filename);
  const rel = relative(
    canonicalDir(resolve(scope.root)),
    join(canonicalDir(dirname(absolute)), basename(absolute)),
  ).replaceAll("\\", "/");
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    return undefined;
  }
  let best: EffectWorkspace | undefined;
  for (const workspace of scope.workspaces) {
    const inside =
      workspace.dir === "." || rel === workspace.dir || rel.startsWith(`${workspace.dir}/`);
    if (inside && (best === undefined || depth(workspace.dir) > depth(best.dir))) {
      best = workspace;
    }
  }
  return best;
}

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length;
}

export function forbidsAmbient(scope: ScopeOptions, workspace: EffectWorkspace): boolean {
  return (
    (scope.deterministicKinds ?? DEFAULT_DETERMINISTIC_KINDS).includes(workspace.kind) ||
    workspace.kind === "vendor" ||
    (workspace.kind === "platform" && !(scope.hosts ?? []).includes(workspace.name))
  );
}

export function clearScopeCache(): void {
  canonicalDirs.clear();
}
