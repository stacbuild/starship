# Starship glossary

Canonical vocabulary for Starship's code, docs, skills, and rule messages.

## Architecture

- **Workspace:** a package Starship checks. In a repository with
  `"workspaces"`, every matched package; in a single-package repository, the
  root package at directory `.`.
- **Kind:** a workspace's role: `app`, `domain`, `vendor`, `platform`,
  `shared`, or `tooling`. `starship.config.ts` declares it; the kind matrix
  decides which kinds may depend on which.
- **Pack:** a plain-data block in `starship.config.ts` that switches on a
  group of checks (`core`, the pyramid packs, `database`, `effect`,
  `ambientEnv`, `oracle`, `sunsets`, `papercuts`, `context`, `fileSize`,
  `thinShell`, `rules`, `oxlint`, `externalImports`).
- **Pyramid pack:** one of the seven rungs of the policy, each owning a
  disjoint set of lint rules or one check step: `boundaries`, `tsconfig`,
  `lintBugs`, `lintStyle`, `deadCode`, `testing`, and `prose`. `core` stands
  for all seven at their defaults.
- **Rung:** the part of the policy one pyramid pack owns; a repository adopts
  Starship one rung at a time.
- **Policy:** the result of `compilePolicy`: declared workspaces matched to
  discovered ones, which every check reads.
- **Zone:** a named set of paths inside one workspace with `allowZones` or
  `denyZones` for relative imports between zones.
- **Allowed paths:** the only paths a workspace's non-test files may live in.
- **Shadowed zone path:** a zone path an earlier zone already holds entirely,
  so the later zone never applies to its files.
- **Package pattern:** an exact package name, a `*` glob that stops at `/`
  (`@vitest/*`), or a `node:` or `bun:` module, matched against the package
  name of an import specifier as written.
- **Tsconfig floor:** the strict compiler flags every workspace tsconfig keeps
  after its `extends` chain resolves.
- **Module:** one directory under `src/` of this package, published as a
  subpath export.

## Findings

- **Finding:** one rule violation with its rule id, file, and detail.
- **Rule metadata:** a rule's reason, fixes ranked `[safe]`, `[care]`, and
  `[person]`, and an example, printed by `starship explain`.
- **Entry:** a file the dead-code check starts from: a package export, bin,
  script, config, test, or a file a tool loads by path.
- **Dead file:** a workspace source file no chain of imports reaches from an
  entry.
- **Unused export:** an export of a reached, non-public module that no reached
  module imports.
- **Retired rule:** a lint rule Starship removed; `starship check` flags a
  config or sunset that still names it.

## Oracles

- **Oracle file:** a `*.oracle.test.ts` file of `oracleProperty` calls that
  check code against an independent model.
- **Law:** an oracle property's human-readable statement, with optional
  `limits`.
- **Owns:** the `owns` entries of an oracle property: the files or
  `file#function` pairs whose mutants it must kill.
- **Gap:** a mutant of owned code that every oracle file survives.
- **Strict ownership:** a mode where a mutant in code no oracle owns also
  fails the run.
- **Oracle lock:** `oracles.lock`, the reviewed copy of every law that
  `starship check` compares against the oracle files.

## Ledgers

- **Sunset:** a `sunsets.yaml` entry for planned temporary scaffolding with a
  retirement trigger and, for `state` and `command` triggers, an `expires`
  date.
- **Papercut:** a `papercuts.yaml` entry for unplanned friction met during a
  task, kept for periodic triage.
