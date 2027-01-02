import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { RuleSelector } from "../../core/index.ts";
import {
  RuleSelector as RuleSelectorSchema,
  RuntimeTarget,
  StarshipKind,
} from "../../core/index.ts";
import { Array, Function, Option, Predicate, Schema, String } from "effect";

const ScopedWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: StarshipKind,
  db: Schema.optionalKey(Schema.String),
  uiServerPaths: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  uiLibrary: Schema.optionalKey(Schema.Boolean),
  domainReads: Schema.optionalKey(Schema.Boolean),
  sharedSchemas: Schema.optionalKey(Schema.Boolean),
  vendorParsers: Schema.optionalKey(Schema.Boolean),
  vendorDrivers: Schema.optionalKey(Schema.Boolean),
  targets: RuntimeTarget.pipe(Schema.Array, Schema.optionalKey),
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

export const repoRelative: {
  (path: string): (root: string) => string | undefined;
  (root: string, path: string): string | undefined;
} = Function.dual(2, (root: string, path: string): string | undefined => {
  const rel = String.replaceAll(
    "\\",
    "/",
  )(relative(canonicalDir(resolve(root)), canonicalFile(path)));
  return rel === ".." || String.startsWith("../")(rel) || isAbsolute(rel) ? undefined : rel;
});

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length;
}

export const owningWorkspace: {
  (
    rel: string,
  ): <W extends { readonly dir: string }>(workspaces: ReadonlyArray<W>) => W | undefined;
  <W extends { readonly dir: string }>(workspaces: ReadonlyArray<W>, rel: string): W | undefined;
} = Function.dual(
  2,
  <W extends { readonly dir: string }>(
    workspaces: ReadonlyArray<W>,
    rel: string,
  ): W | undefined => {
    let best: W | undefined;
    for (const workspace of workspaces) {
      const dir = String.replaceAll("\\", "/")(workspace.dir);
      const inside = dir === "." || rel === dir || String.startsWith(`${dir}/`)(rel);
      if (inside && (best === undefined || depth(dir) > depth(best.dir))) {
        best = workspace;
      }
    }
    return best;
  },
);

export const packageRelative: {
  (rel: string): (workspace: { readonly dir: string }) => string;
  (workspace: { readonly dir: string }, rel: string): string;
} = Function.dual(2, (workspace: { readonly dir: string }, rel: string): string => {
  if (workspace.dir === ".") {
    return rel;
  }
  return rel === workspace.dir ? "" : String.slice(workspace.dir.length + 1)(rel);
});

const PARSER_PATH = /^src\/parsers\//;

export const isVendorParserPath: {
  (fileRelative: string): (workspace: ScopedWorkspace) => boolean;
  (workspace: ScopedWorkspace, fileRelative: string): boolean;
} = Function.dual(
  2,
  ({ kind, vendorParsers }: ScopedWorkspace, fileRelative: string): boolean =>
    kind === "vendor" && vendorParsers === true && PARSER_PATH.test(fileRelative),
);

const DRIVER_PATH = /^src\/drivers\//;

export const isVendorDriverPath: {
  (fileRelative: string): (workspace: ScopedWorkspace) => boolean;
  (workspace: ScopedWorkspace, fileRelative: string): boolean;
} = Function.dual(
  2,
  ({ kind, vendorDrivers }: ScopedWorkspace, fileRelative: string): boolean =>
    kind === "vendor" && vendorDrivers === true && DRIVER_PATH.test(fileRelative),
);

const READ_PATH = /^src\/reads\//;

export const isDomainReadPath: {
  (fileRelative: string): (workspace: ScopedWorkspace) => boolean;
  (workspace: ScopedWorkspace, fileRelative: string): boolean;
} = Function.dual(
  2,
  ({ kind, domainReads }: ScopedWorkspace, fileRelative: string): boolean =>
    kind === "domain" && domainReads === true && READ_PATH.test(fileRelative),
);

const SCHEMA_PATH = /^src\/schemas\//;

export const isSharedSchemaPath: {
  (fileRelative: string): (workspace: ScopedWorkspace) => boolean;
  (workspace: ScopedWorkspace, fileRelative: string): boolean;
} = Function.dual(
  2,
  ({ kind, sharedSchemas }: ScopedWorkspace, fileRelative: string): boolean =>
    kind === "shared" && sharedSchemas === true && SCHEMA_PATH.test(fileRelative),
);

export const selects: {
  (workspace: {
    readonly name: string;
    readonly kind: string;
  }): (selector: RuleSelector) => boolean;
  (selector: RuleSelector, workspace: { readonly name: string; readonly kind: string }): boolean;
} = Function.dual(
  2,
  (selector: RuleSelector, workspace: { readonly name: string; readonly kind: string }): boolean =>
    Predicate.isString(selector)
      ? selector === workspace.name
      : Array.some(selector.kind, (kind) => kind === workspace.kind),
);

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
