---
name: sunsets
description: Add, inspect, retire, or respond to a failing temporary workaround in `sunsets.yaml`. Use whenever introducing planned temporary scaffolding, retiring a workaround, or handling a `starship check` sunset failure in CI.
---

# Sunsets

`sunsets.yaml` is the repository's schema-validated ledger of **planned temporary
scaffolding and workarounds**. Temporary workarounds never live in inline code
comments or hot-loaded prompt docs. They live here with an explicit retirement
trigger and human owner.

## When to use `sunsets.yaml` vs. elsewhere

- **Planned temporary scaffolding or workaround with an exit condition** →
  add an entry to `sunsets.yaml` (this skill).
- **Unplanned friction you just stumbled on** → use the `log-papercut` skill
  (`papercuts.yaml`), not `sunsets.yaml`.
- **Brief backend-to-web deploy skew** → do **not** add a compatibility shim
  or sunset entry at all.

## Adding an entry

1. Never add inline `// temporary` or `// workaround` comments in source files.
2. Append one entry to root `sunsets.yaml` matching `sunsets.schema.json`:
   - `id`: unique kebab-case identifier.
   - `paths`: non-empty list of repo-relative file paths, directories, or globs
     covering the workaround (every pattern must match at least one live file;
     a directory covers every file under it). Write a route folder such as
     `"src/app/users/[userId]/page.tsx"` as it is on disk, without escapes,
     and quote it.
   - `reason`: one factual sentence explaining why the workaround exists.
   - `trigger`:
     - `{ kind: semver, package: <name>, condition: "<range>" }`: best choice
       when waiting on a dependency or runtime upgrade.
     - `{ kind: command, run: "<cmd>" }`: exits `0` when ready to retire and
       exits `1` while pending (requires `expires`).
     - `{ kind: state, check: "<condition>" }`: external or operational state
       (requires `expires`).
   - `expires`: `"YYYY-MM-DD"` review deadline (mandatory for `state` and
     `command` triggers; optional for `semver`).
   - `quarantine: true` (optional): use when the workaround must not spread to
     new callers.
   - `waiveDagEdges` (optional): exact workspace edges the workaround keeps,
     each `{ manifest: <package.json>, dependency: <package>, field: <field> }`.
     `starship check` and `starship dag` report that edge as a warning only
     while the entry has no failing finding.
   - `waiveImports` (optional): exact imports the workaround keeps, each
     `{ manifest: <package.json>, specifier: "<package/subpath>" }`, which
     `starship/boundary-imports` allows. List every waiver's `manifest` in
     `paths`.
   - `waiveLint` (optional): lint rules the workaround switches off, each
     `{ rule: <plugin/rule>, path: <file, directory, or glob> }`. The host's
     Oxlint config spreads `sunsetLintOverrides(root)` into `overrides`, so
     the rule is off for that path until the entry is deleted. Every `path`
     must match a file and fall under the entry's `paths`. A directory or glob
     never covers a file you just added. `oracle/require-oracle-tests` takes
     only exact file paths (`starship/broad-oracle-test-waiver`). Quote a rule id
     that starts with `@` (`rule: "@nkzw/no-instanceof"`): YAML rejects an
     unquoted `@`, and an invalid ledger stops `starship lint`. It also
     downgrades the findings of a few check rules to warnings while the entry
     is active: `starship/dead-file`, `starship/misnamed-test-file`,
     `starship/unused-export`, `starship/shared-single-consumer`,
     `starship/stale-oxlint-config`,
     `starship/allowed-markdown`, `starship/tsconfig-effect-plugin`, and
     `starship/context` (a package's missing `GLOSSARY.md` and
     `CONTEXT-MAP.md` row). Any other `starship/` check rule fails setup. A test suite
     still waiting to be renamed to a test kind or ported to oracles uses
     `{ rule: oracle/require-oracle-tests, path: <its files> }`.
   - `waiveOwnership` (optional): code strict oracle ownership skips while
     the entry exists, each `{ path: <file, directory, or glob> }`.
     `shared`, `domain`, and `vendor` packages are always strict and take no
     `exclude`, so this is the only way to stage code no oracle owns yet,
     such as a vendor client adopted before its oracles. `starship oracle`
     reads the paths through `sunsetOwnershipWaivers(root)`; every `path`
     must match a file and fall under the entry's `paths`. Shrink the list
     as oracles take files over, and delete the entry when none is left.
   - `remove`: exact cleanup steps once triggered.
   - `owner`: the human responsible for retiring or extending it.
3. Run `starship check` to confirm schema validity and path matching.

## Retiring an entry

Delete the temporary code **and** its `sunsets.yaml` entry in the same PR.
Leaving an orphaned entry behind fails `starship check` immediately.

## When a sunset fails CI (`semver`/`command` triggered or `expires` passed)

**STOP and hand the decision back to the user / `owner`.**

- Present the failing entry's `id`, `owner`, `reason`, `trigger`/`expires`,
  and `remove` instructions.
- Ask the user whether to:
  1. Retire the workaround now using `remove` (and delete the `sunsets.yaml`
     entry), or
  2. Explicitly extend `expires` (for an expired entry) or update `trigger`
     (for a triggered `semver`/`command` entry) as decided by the user.
- **NEVER** silently bump `expires`, delete the check, or bypass
  `starship check` on your own.
