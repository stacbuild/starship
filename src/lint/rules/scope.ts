import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { RuleSelector } from "../../core/index.ts";
import {
  RuleSelector as RuleSelectorSchema,
  RuntimeTarget,
  StarshipKind,
} from "../../core/index.ts";
import { Option, Predicate, Schema } from "effect";

const ScopedWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: StarshipKind,
  db: Schema.optionalKey(Schema.String),
  uiServerPaths: Schema.optionalKey(Schema.Array(Schema.String)),
  uiLibrary: Schema.optionalKey(Schema.Boolean),
  targets: Schema.optionalKey(Schema.Array(RuntimeTarget)),
});

type ScopedWorkspace = typeof ScopedWorkspace.Type;

export const ScopeFields = {
  root: Schema.String,
  workspaces: Schema.Array(ScopedWorkspace),
};

export const Selectors = Schema.Array(RuleSelectorSchema);

export const SCOPE_SCHEMA_PROPERTIES = {
  root: { type: "string" },
  workspaces: { type: "array", items: { type: "object" } },
};

export const SELECTORS_SCHEMA = {
  type: "array",
  items: { anyOf: [{ type: "string" }, { type: "object" }] },
};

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

function canonicalFile(path: string): string {
  const absolute = resolve(path);
  return join(canonicalDir(dirname(absolute)), basename(absolute));
}

export function isLintedFile(filename: string): boolean {
  return filename.length > 0 && filename !== "<input>";
}

export function repoRelative(root: string, path: string): string | undefined {
  const rel = relative(canonicalDir(resolve(root)), canonicalFile(path)).replaceAll("\\", "/");
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel) ? undefined : rel;
}

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length;
}

export function owningWorkspace<W extends { readonly dir: string }>(
  workspaces: ReadonlyArray<W>,
  rel: string,
): W | undefined {
  let best: W | undefined;
  for (const workspace of workspaces) {
    const dir = workspace.dir.replaceAll("\\", "/");
    const inside = dir === "." || rel === dir || rel.startsWith(`${dir}/`);
    if (inside && (best === undefined || depth(dir) > depth(best.dir))) {
      best = workspace;
    }
  }
  return best;
}

export function packageRelative(workspace: { readonly dir: string }, rel: string): string {
  if (workspace.dir === ".") {
    return rel;
  }
  return rel === workspace.dir ? "" : rel.slice(workspace.dir.length + 1);
}

export function selects(
  selector: RuleSelector,
  workspace: { readonly name: string; readonly kind: string },
): boolean {
  return Predicate.isString(selector)
    ? selector === workspace.name
    : selector.kind.some((kind) => kind === workspace.kind);
}

export function describeWorkspace(workspace: {
  readonly name: string;
  readonly kind: string;
}): string {
  return `${workspace.name} (${workspace.kind})`;
}

export function cachedOptions<A>(
  decode: (input: unknown) => Option.Option<A>,
): (options: ReadonlyArray<unknown> | undefined) => A | undefined {
  const cache = new WeakMap<object, A | undefined>();
  return (options) => {
    const first = options?.[0];
    if (!Predicate.isObject(first)) {
      return Option.getOrUndefined(decode(first));
    }
    if (cache.has(first)) {
      return cache.get(first);
    }
    const value = Option.getOrUndefined(decode(first));
    cache.set(first, value);
    return value;
  };
}

export function clearScopeCaches(): void {
  canonicalDirs.clear();
}

const RELATIVE_SPECIFIER = /^\.\.?(?:\/|$)/;

export function isRelativeSpecifier(specifier: string): boolean {
  return RELATIVE_SPECIFIER.test(specifier) || isAbsolute(specifier);
}
