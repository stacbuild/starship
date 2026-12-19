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
  group of checks (`core`, `database`, `effect`, `ambientEnv`, `oracle`,
  `sunsets`, `papercuts`, `context`, `fileSize`, `thinShell`, `rules`).
- **Policy:** the result of `compilePolicy`: declared workspaces matched to
  discovered ones, which every check reads.
- **Zone:** a named set of paths inside one workspace with `allowZones` or
  `denyZones` for relative imports between zones.
- **Allowed paths:** the only paths a workspace's non-test files may live in.
- **Module:** one directory under `src/` of this package, published as a
  subpath export.

## Findings

- **Finding:** one rule violation with its rule id, file, and detail.
- **Rule metadata:** a rule's reason, fixes ranked `[safe]`, `[care]`, and
  `[person]`, and an example, printed by `starship explain`.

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
