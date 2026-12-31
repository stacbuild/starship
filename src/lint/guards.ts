import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { CompiledPolicy, StarshipConfig } from "../core/index.ts";
import {
  isTestFile,
  isTestSupportFile,
  matchGlobWithin,
  StarshipKind,
  strictOwnershipOf,
} from "../core/index.ts";
import { Array, Function, Schema, String } from "effect";
import { adapterOf } from "./rules/adapter-paths.ts";
import { owningWorkspace, packageRelative } from "./rules/scope.ts";

const WorkspaceGuard = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: StarshipKind,
  strict: Schema.optionalKey(Schema.Struct({ exclude: Schema.Array(Schema.String) })),
  allowedPaths: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  tests: Schema.Boolean,
});

export type WorkspaceGuard = typeof WorkspaceGuard.Type;

export const GuardsField = {
  guards: WorkspaceGuard.pipe(Schema.Array, Schema.optionalKey),
};

export const GUARDS_SCHEMA_PROPERTY = {
  guards: { type: "array", items: { type: "object" } },
};

type GuardedRule =
  | "starship/file-size"
  | "starship/thin-shell"
  | "starship/no-pure-modules-in-shell"
  | "starship/adapter-branches"
  | "starship/no-junk-drawer-files"
  | "starship/boundary-imports";

type Coverage = "both" | "oracles" | "tests";

type GuardScope = "module" | "package";

const CHECK_AGAIN = "re-run `starship check`";

const NO_GOLFING = "Do not golf lines or rewrite branches to squeeze under the cap.";

const GUARD_NOTES: Readonly<
  Record<
    GuardedRule,
    { readonly scope: GuardScope; readonly warning: string; readonly act: string }
  >
> = {
  "starship/file-size": { scope: "module", warning: NO_GOLFING, act: "split or extract cleanly" },
  "starship/thin-shell": {
    scope: "package",
    warning: NO_GOLFING,
    act: "simplify or extract cleanly",
  },
  "starship/no-pure-modules-in-shell": {
    scope: "package",
    warning: "Do not add an unused import or global to make the module look like a shell.",
    act: "move the module cleanly",
  },
  "starship/adapter-branches": { scope: "package", warning: NO_GOLFING, act: "extract cleanly" },
  "starship/no-junk-drawer-files": {
    scope: "module",
    warning:
      "Do not rename the file to another vague name or move its exports into a new grab bag.",
    act: "move each export cleanly",
  },
  "starship/boundary-imports": {
    scope: "module",
    warning: "Do not re-export, copy, or deep-import across the boundary to silence it.",
    act: "move the code cleanly",
  },
};

const SUBJECTS: Readonly<Record<GuardScope, Readonly<Record<Coverage, string>>>> = {
  module: {
    both: "Oracles and tests guard this module",
    oracles: "Oracles guard this module",
    tests: "Tests guard this package",
  },
  package: {
    both: "Oracles guard the code you extract to and tests guard this package",
    oracles: "Oracles guard the code you extract to",
    tests: "Tests guard this package",
  },
};

const ADAPTER_KINDS: ReadonlySet<StarshipKind> = new Set(["domain", "vendor"]);

const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules"]);

function childPath(dir: string, name: string): string {
  return dir === "." ? name : `${dir}/${name}`;
}

function listEntries(root: string, dir: string) {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
}

function holdsTestFile(root: string, dir: string, nested: ReadonlySet<string>): boolean {
  const pending = [dir];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const entry of listEntries(root, current)) {
      const path = childPath(current, entry.name);
      if (entry.isFile() && isTestFile(entry.name)) {
        return true;
      }
      if (
        entry.isDirectory() &&
        !SKIPPED_DIRS.has(entry.name) &&
        !String.startsWith(".")(entry.name) &&
        !nested.has(path)
      ) {
        pending.push(path);
      }
    }
  }
  return false;
}

export const workspaceGuards: {
  (config: StarshipConfig, policy: CompiledPolicy): (root: string) => ReadonlyArray<WorkspaceGuard>;
  (root: string, config: StarshipConfig, policy: CompiledPolicy): ReadonlyArray<WorkspaceGuard>;
} = Function.dual(
  3,
  (root: string, config: StarshipConfig, policy: CompiledPolicy): ReadonlyArray<WorkspaceGuard> =>
    Array.map(policy.workspaces, (workspace) => {
      const nested = new Set(
        Array.flatMap(policy.workspaces, (other) =>
          other.dir === workspace.dir ? [] : [other.dir],
        ),
      );
      const strict = strictOwnershipOf(config, workspace);
      const base: WorkspaceGuard = {
        name: workspace.name,
        dir: workspace.dir,
        kind: workspace.kind,
        tests: holdsTestFile(root, workspace.dir, nested),
      };
      const withPaths: WorkspaceGuard =
        workspace.allowedPaths === undefined
          ? base
          : { ...base, allowedPaths: [...workspace.allowedPaths] };
      return strict === undefined
        ? withPaths
        : { ...withPaths, strict: { exclude: [...strict.exclude] } };
    }),
);

export const isAllowedWorkspacePath: {
  (repoRel: string): (guard: WorkspaceGuard | undefined) => boolean;
  (guard: WorkspaceGuard | undefined, repoRel: string): boolean;
} = Function.dual(2, (guard: WorkspaceGuard | undefined, repoRel: string): boolean => {
  if (guard?.allowedPaths === undefined) {
    return true;
  }
  const rel = packageRelative(guard, repoRel);
  return Array.some(guard.allowedPaths, (path) => matchGlobWithin(path, rel));
});

function strictCovers(guard: WorkspaceGuard, fileRel: string): boolean {
  const { strict } = guard;
  return (
    strict !== undefined &&
    String.startsWith("src/")(fileRel) &&
    !isTestSupportFile(fileRel) &&
    !(ADAPTER_KINDS.has(guard.kind) && adapterOf(fileRel) !== undefined) &&
    !Array.some(strict.exclude, (glob) => matchGlobWithin(glob, fileRel))
  );
}

function coverageOf(oracles: boolean, tests: boolean): Coverage | undefined {
  if (oracles) {
    return tests ? "both" : "oracles";
  }
  return tests ? "tests" : undefined;
}

function capitalize(text: string): string {
  return `${String.toUpperCase(String.slice(0, 1)(text))}${String.slice(1)(text)}`;
}

function guardNote(rule: GuardedRule, guard: WorkspaceGuard, fileRel: string): string {
  const note = GUARD_NOTES[rule];
  const oracles =
    note.scope === "package" ? guard.strict !== undefined : strictCovers(guard, fileRel);
  const coverage = coverageOf(oracles, guard.tests);
  return coverage === undefined
    ? `${note.warning} ${capitalize(note.act)} and ${CHECK_AGAIN}.`
    : `${note.warning} ${SUBJECTS[note.scope][coverage]}: ${note.act} and ${CHECK_AGAIN}.`;
}

export const withGuardNote: {
  (
    rule: GuardedRule,
    guards: ReadonlyArray<WorkspaceGuard> | undefined,
    rel: string,
  ): (message: string) => string;
  (
    message: string,
    rule: GuardedRule,
    guards: ReadonlyArray<WorkspaceGuard> | undefined,
    rel: string,
  ): string;
} = Function.dual(
  4,
  (
    message: string,
    rule: GuardedRule,
    guards: ReadonlyArray<WorkspaceGuard> | undefined,
    rel: string,
  ): string => {
    const guard = guards === undefined ? undefined : owningWorkspace(guards, rel);
    const note =
      guard === undefined ? undefined : guardNote(rule, guard, packageRelative(guard, rel));
    return note === undefined ? message : `${message} ${note}`;
  },
);
