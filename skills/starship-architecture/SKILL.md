---
name: starship-architecture
description: Decide where code lives in a Starship repository: workspace kinds, zones, allowedPaths, file names, module splits, thin I/O adapters, tsconfigs, and dead code. Use when adding a package, directory, file, export, or type, when splitting a large file, and whenever a kind-matrix, import-zone, shadowed-zone, allowed-paths, file-size, no-junk-drawer-files, tsconfig, dead-file, or unused-export finding appears.
---

# Starship architecture

## Workspace kinds

`starship.config.ts` declares every workspace's kind once, by package name or
by directory glob. No `package.json` carries it.

| Kind | Holds |
| :--- | :--- |
| `app` | Composition roots and UI. Runs Effects and wires Layers. |
| `domain` | Transport-neutral services, oracle files, a `CONTEXT.md`, and an optional `db` slice. |
| `vendor` | External API clients and live adapters. With `db`, a stateful vendor that owns its tables. |
| `platform` | Runtime server foundations: database, HTTP, mail, observability. |
| `shared` | Browser-safe pure values, schemas, and wire contracts. |
| `tooling` | Dev, test, lint, CI, and release tooling. Never ships. |

Dependencies point down: `app` -> `domain` | `vendor` -> `platform` ->
`shared`. A `domain` and a `vendor` never import each other: the calling
package declares a port, and the app wires the other package into it. Run
`starship dag` to print the graph and `starship check` to verify it.
`starship check` judges `package.json` edges; `starship lint` judges imports
with `starship/boundary-imports`, which also requires every cross-workspace
import to use the package name, never a relative path into another
workspace.

Inside one workspace:

- `zones` name internal layers by path, and each zone's `allowZones` and
  `denyZones` say which zones it may import. `starship lint` checks relative
  imports with `starship/import-zone`: search lint output for
  `starship(import-zone)` and run `starship explain starship/import-zone`.
  A file belongs to the first zone that holds it, so declare a specific zone
  before the broad zone that contains it; `starship check` reports a zone path
  an earlier zone hides (`starship/shadowed-zone`).
- `allowedPaths` lists the only paths a non-test file may live under
  (`starship/allowed-paths`). Ask the owner before adding a top-level
  directory to it.
- Give a new workspace that holds TypeScript its own `tsconfig.json` that
  extends `@stacbuild/starship/tsconfig.json`, the Effect preset, or the
  repository's shared base (`starship/tsconfig-missing`). Never turn a strict
  flag off in it (`starship/tsconfig-floor`).

## Name each file after what it owns

- Name a module after the domain concept or role it owns: `invoice.ts`,
  `refund-policy.ts`, `http-client.ts`. Never create `types.ts`, `helpers.ts`,
  `utils.ts`, `common.ts`, `misc.ts`, `shared.ts`, or a numbered split such as
  `orders-part2.ts` (`starship/no-junk-drawer-files`).
- Put a type beside the code that produces it. Let TypeScript infer a type
  that only one place uses.
- Use `type`, not `interface`: `type Order = { readonly id: string }`, and
  `type Refund = Order & { readonly reason: string }` to extend
  (`typescript/consistent-type-definitions`). Only a global augmentation that
  TypeScript merges, such as `declare global { namespace Cloudflare { interface
  Env { ... } } }`, keeps `interface`, with the rule off for that exact file in
  `Starship.oxlint({ overrides })` in `starship.config.ts`.

## Export only what a caller imports

Every source file is reachable from an entry, and every export has an
importer (`starship check`, `deadcode` step):

- Delete a file no entry reaches (`starship/dead-file`). When a tool loads it
  by name, add its path to `Starship.deadCode({ entry })` instead.
- Export a name only when another module imports it
  (`starship/unused-export`). Drop the `export` keyword from a name only its
  own file uses, and delete a name nothing uses.
- A package's public surface is its `package.json` `exports`; everything else
  stays internal to the package.

## Split along a real seam

When a file passes its `fileSize` budget (`starship/file-size`), work down
this list:

1. Remove redundant manual types: infer concrete services with
   `Context.Service<Self>()(id, { make })` (the `starship-effect` skill), and
   infer query and helper return types.
2. Separate I/O from logic: queries and row mapping in `src/repo/`, HTTP calls
   and response decoding in `src/http/`, and rules, parsers, and calculations
   in pure modules.
3. Split a module that holds several subdomains along its domain nouns, with
   one `HttpApiGroup` per file.

Never split by size alone into `-part2` files or a grab-bag module.

## Keep I/O adapters thin

Files under `src/repo/**` and `src/http/**` map data and nothing else: build
the query or request, decode the result with Schema, and return it. Every
business decision (a limit, a state transition, a price, a permission) lives
in a pure module that an oracle owns.

That split keeps strict oracle ownership honest. A
`Starship.oracle({ strict })` rule fails `starship oracle` on code no oracle
owns, outside the rule's `exclude` paths, and repositories usually exclude
only the adapter directories:

```ts
Starship.oracle({
  strict: [{ kind: ["domain", "vendor"], exclude: ["src/repo", "src/http"] }],
}),
```

A decision placed in an excluded adapter needs no owner, so nothing makes an
oracle check it. Move the decision into a pure module and own it. Never widen
`exclude` to make a run pass. A `Starship.thinShell({ budgets })` pack caps
the branch points (`if`, `?:`, a `case` with a test, loops, `&&`, `||`) of
each function under the paths it names (`starship/thin-shell`); `??` does not
count, and a nested function counts on its own. Paths are
repository-relative, and the last budget whose paths match a file wins:

```ts
Starship.thinShell({
  budgets: [
    { maxBranches: 6, paths: ["packages/*/src/repo/**", "packages/*/src/http/**"] },
    { maxBranches: 2, paths: ["packages/orders/src/http/**"] },
  ],
}),
```

When a shell function passes its budget, extract the decision into a pure
function an oracle owns and call it from the shell. Write a default for an
absent value with `??`. Ask the owner before raising a budget.

## Rule index

Run `starship explain <rule-id>` for a rule's reason, its fixes ranked
`[safe]`, `[care]`, and `[person]`, and an example. `starship explain` with no
id lists every rule.

- `starship/kind-matrix`, `starship/domain-vendor-isolation`
- `starship/boundary-imports` (lint: imports across workspaces)
- `starship/import-zone`, `starship/shadowed-zone`, `starship/allowed-paths`
- `starship/tsconfig-missing`, `starship/tsconfig-floor`
- `starship/dead-file`, `starship/unused-export`
- `starship/file-size`, `starship/no-junk-drawer-files`, `starship/thin-shell`
- `typescript/consistent-type-definitions`
