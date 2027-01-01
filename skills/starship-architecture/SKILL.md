---
name: starship-architecture
description: Decide where code lives in a Starship repository, by workspace kinds, zones, allowedPaths, file names, module splits, the two-way I/O walls around src/repo and src/http adapters, test file kinds and testkits, tsconfigs, dead code, and what a web and a mobile app share, and split work across parallel agents. Use when adding a package, directory, file, test, export, or type, when splitting a large file, when adding a second app, when a lead agent branches subagents from a shared commit, and whenever a kind-matrix, import-zone, shadowed-zone, allowed-paths, file-size, no-junk-drawer-files, io-imports, no-db-reexport, runtime-targets, adapter-io, adapter-branches, thin-shell, no-pure-modules-in-shell, max-depth, max-lines-per-function, require-oracle-tests, no-test-imports, contract-boundary, require-parser-tests, require-read-tests, require-schema-tests, schema-module-only, shared-single-consumer, tsconfig, dead-file, or unused-export finding appears.
---

# Starship architecture

## Workspace kinds

`starship.config.ts` declares every workspace's kind once, by package name or
by directory glob. No `package.json` carries it.

| Kind | Holds |
| :--- | :--- |
| `service` | Backend composition roots: APIs, workers, jobs. Runs Effects and wires Layers. |
| `ui` | Web and mobile frontends. `ui.serverPaths` adds a thin server. `ui: { library: true }` marks components and hooks that several apps share. |
| `domain` | Transport-neutral services, oracle files, a `GLOSSARY.md`, and an optional `db` slice. `domain: { reads: true }` has contract tests check read models in `src/reads/**` instead of oracles. |
| `vendor` | External API clients and live adapters. With `db`, a stateful vendor that owns its tables. `vendor: { parsers: true }` has contract tests check `src/parsers/**` instead of oracles, and `vendor: { drivers: true }` does the same for browser and web-protocol drivers in `src/drivers/**`. |
| `platform` | Runtime server foundations: database, HTTP, mail, observability. `platform: { serviceOnly: true }` marks an error reporter or a worker runtime that only services use. |
| `shared` | Browser-safe pure values, schemas, and wire contracts. Mark a wire package `wire: true` so `domain`, `vendor`, `platform`, and non-wire `shared` packages never import it (`starship/wire-isolation`). List the runtimes of a package that more than one app imports in `targets` (`starship/runtime-targets`). `shared: { schemas: true }` has contract tests check schemas in `src/schemas/**` instead of oracles. |
| `tooling` | Dev, test, lint, CI, and release tooling. Never ships. |

Dependencies point down: `service` -> `domain` | `vendor` -> `platform` ->
`shared`, and `ui` -> ui library -> `shared`. Files under `ui.serverPaths` may
also import the packages `ui.allowServer` lists. Only `tooling` depends on a
`service` or an app `ui`. A `domain` and a `vendor` never import each other: the calling
package declares a port, and the service wires the other package into it. Run
`starship explain kinds` before you add a dependency: it prints which kinds each
kind may use, and the packages and custom rules of `starship.config.ts`. Run
`starship dag` to print the graph and `starship check` to verify it.
`starship check` judges `package.json` edges; `starship lint` judges imports
with `starship/boundary-imports`, which also requires every cross-workspace
import to use the package name, never a relative path or a `tsconfig.json`
`paths` alias into another workspace.

### Place code by its concern

Keep code in the file that uses it until it is a rule an oracle should own or a
second workspace needs it. Then pick the package by what the code is about,
never by whether it is pure:

| Concern | Goes to |
| :--- | :--- |
| Business rule, price, state transition, permission, invariant, refusal reason | `domain` |
| Database, HTTP rate limits and caches, mail, token signing | `platform` |
| Observability and PII scrubbing, retries, polling, recovery sweeps | `platform: { serviceOnly: true }` |
| Wire contract, or a business or view-model state rule that two or more workspaces or browser code use | `shared` |
| Boot entrypoint, CLI flags, Layer provision | the `service`, as private helpers in the same file |
| Labels, copy, and predicates of one component | the `ui`, beside the component |
| Presentation formatting and visual tokens, such as tooltip truncation, hover labels, and theme swatch names | the `ui`, as private helpers in the `.tsx` file or in a browser-only module outside `ui.serverPaths` |

Never move observability scrubbing, CLI flags, or the copy of one component
into a `domain` or `shared` (`*-contracts`) package. A scrubber such as
`scrubEvent` belongs in `@acme/observability`, even though it is pure.

To place a pure UI helper, ask what breaks when its result changes. If only the
look or the wording changes, it stays in the `ui` workspace and gets no law, at
most a contract test beside it: a
48-character tooltip limit, an "Add to" hover label, a default swatch named
`"sand"`. If a user can do, see, or pay something they should not, it is a rule:
move it to `shared`, or to `domain` when only server code calls it, and state it
in a law that `oracles.lock` records.

### Keep reporting and retries in services: serviceOnly platforms

Declare `platform: { serviceOnly: true }` on a `platform` package that reports
errors, polls, or retries:

```ts
"@acme/observability": { kind: "platform", platform: { serviceOnly: true } },
"@acme/worker-runtime": { kind: "platform", platform: { serviceOnly: true } },
```

- A `service`, `tooling`, another `serviceOnly` platform package, and the
  `ui.serverPaths` of a `ui` that lists it in `ui.allowServer` may use it. A
  `domain`, a `vendor`, a `shared` package, and a plain `platform` package may
  not, in tests and `devDependencies` too (`starship/kind-matrix`).
- When a `domain` needs it, return a typed failure or a value, and let the
  service retry, poll, or report. Never pass attempt counts into the `domain`,
  and never declare a reporting port there that copies the platform package.
- Put a loop that several jobs share, such as a recovery sweep, in the
  `serviceOnly` worker runtime. The service passes it the `domain` call.

### Zones and allowed paths

Inside one workspace:

- `zones` name internal layers by path, and each zone's `allowZones` and
  `denyZones` say which zones it may import. `starship lint` checks relative
  imports, `paths` aliases, and `#` subpath imports with
  `starship/import-zone`: search lint output for
  `starship(import-zone)` and run `starship explain starship/import-zone`.
  A file belongs to the first zone that holds it, so declare a specific zone
  before the broad zone that contains it; `starship check` reports a zone path
  an earlier zone hides (`starship/shadowed-zone`).
- `allowedPaths` lists the only paths a production file (not a test file or
  testkit) may live under (`starship/allowed-paths`). Ask the owner before adding a top-level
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
  (`starship/consistent-type-definitions`). Only an augmentation that
  TypeScript merges keeps `interface`, and the rule exempts it: an `interface`
  inside `declare global` or `declare module "..."`, such as `declare global {
  namespace Cloudflare { interface Env { ... } } }`.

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

`Starship.fileSize()` allows 350 lines of code per file in `service` and `ui`
workspaces, 50 in their `src/index.ts`, and 500 elsewhere, unless `budgets`
names the path. When a file passes its budget (`starship/file-size`), work
down this list:

1. Move I/O out of the file: queries and row mapping to `src/repo/`, HTTP
   calls and response decoding to `src/http/`, and each `Context.Service` into
   its own file, so the rules, parsers, and calculations left behind sit in
   pure modules an oracle owns.
2. Split the remaining module along its domain nouns, one concept and one
   `HttpApiGroup` per file, each named after what it owns.

The finding names the seam it sees: the `Context.Service` classes to move
apart, the I/O declarations mixed with pure ones and the adapter file they
move to, or the groups of declarations that never reference each other. Never
split by size alone into `-part2` files or a grab-bag module, and never golf
lines to fit the budget.

## Keep I/O behind two walls

I/O lives only in adapters, and adapters hold only I/O. In a `domain` or
`vendor` package the adapters are `src/repo/` (the database) and `src/http/`
(HTTP); a `shared` package has none and reaches no I/O at all. Five lint
rules hold the walls on production files of every `domain`, `vendor`, and
`shared` workspace, in every config:

| Lock | Rule | Fails |
| :--- | :--- | :--- |
| A | `starship/io-imports` | A value import of the database set outside `src/repo/**`, or of the HTTP set (or a use of `fetch`, `XMLHttpRequest`, or `WebSocket`) outside `src/http/**`. In `shared`, any database, HTTP, file system, network, process, `bun`, `cloudflare:*`, React Native, or Expo import, and any use of `document`, `window`, `navigator`, or browser storage. |
| A | `starship/no-db-reexport` | A value export of the database set from any workspace except `tooling`, such as `export * from "drizzle-orm"`. Import the ORM directly in `src/repo/**`; a `platform` database package exports only its client and schema slices. While the re-export exists, waived or not, Lock A treats that whole package as part of the database set. |
| Core to adapters | `starship/adapter-imports` | An import of `src/repo/**`, `src/http/**`, or turned-on `src/drivers/**` from any other production or oracle file of the package, except `src/index.ts` and `src/live.ts`. An import of the package's own `src/index.ts` or `src/live.ts`, by path or by package name, counts when an adapter is behind that file: import the module that declares the value. `import type` and `typeof import(...)` fail too: declare a shared type in the core. |
| B1 | `starship/adapter-io` | A file under `src/repo/**` that reaches no database module, or one under `src/http/**` that reaches no HTTP module or global and imports no other `vendor` workspace. |
| B2 | `starship/adapter-branches` | An adapter function over 6 branch points, or an adapter file over 12 in total. |

The database set is the `Starship.database` package with its subpaths plus
the SQL drivers and ORMs; the HTTP set is the Effect and `@effect/platform`
HTTP clients, `undici`, `axios`, and the other fetch libraries, `node:http`,
`node:https`, `node:http2`, `node:dns`, and `node:dns/promises`, plus the
packages `Starship.ioWalls({ httpPackages })` adds. HTTP API declarations
(`HttpApiGroup`, `HttpApiEndpoint`) are not transport, so a `shared` wire
package may declare an API. `import type` carries no I/O: a pure module may
import a row type from the database schema.

Put each piece where the walls expect it:

- A query, a row mapping, or a transaction: `src/repo/<noun>.ts`, importing
  the database package.
- A request, a response decode, or a webhook key fetch: `src/http/<noun>.ts`,
  importing the HTTP client.
- A third-party SDK client: `src/http/<noun>.ts` of a `vendor` package, or of
  the one `domain` that uses it. When that file calls neither `fetch` nor
  `HttpClient` itself, list the SDK in `Starship.ioWalls({ httpPackages })`.
  B1 then accepts the file, and Lock A keeps the SDK out of the core.
- A parser, rule, calculation, permission, or state transition: a pure module
  outside both, such as `src/<noun>.ts` or `src/<noun>-rules.ts`, owned by an
  oracle.
- A read model, which shapes rows for one page or report, in a `domain` that
  declares `domain: { reads: true }`: a pure projection in `src/reads/<noun>.ts`.
  Its query stays in `src/repo/**`, which may import it. A read model imports the
  core and row types, never `src/repo/**` or `src/http/**`, and no core or oracle
  file imports it back (`starship/adapter-imports`).
- A payload schema in a `shared` package that declares
  `shared: { schemas: true }`: `src/schemas/<noun>.ts`. It exports schemas,
  curried runners such as `Schema.decodeUnknownOption(Fee)`, and constants, and
  imports nothing else of its own package but types
  (`starship/schema-module-only`). A business function stays outside
  `src/schemas/`, where an oracle owns it.
- A parser of another site's HTML, JSON-LD, PDF, or email in a `vendor` that
  declares `vendor: { parsers: true }`: `src/parsers/<source>/`, checked by a
  contract test on saved fixtures. A rule that every parser shares stays outside
  `src/parsers/`, where an oracle owns it.
- Playwright or web-protocol code that steers a live site, in a `vendor` that
  declares `vendor: { drivers: true }`: `src/drivers/<source>/`, with no branch
  cap. Each file reaches a browser or HTTP, itself or through other drivers and
  `src/http/**` (`starship/driver-io`), and none imports `src/repo/**`. Keep
  parsers and rules outside it, and import them from the driver.
- A function that `page.evaluate` or `addInitScript` runs in the browser page:
  `<name>.page-script.ts` (`.mts` and `.cts` too) in a `platform` or `tooling`
  package, in `src/http/**` of a `vendor`, or in `src/drivers/**` with
  `vendor: { drivers: true }`. It may use `fetch`, timers, `async`, and
  `document`, and it imports only types and other page scripts
  (`starship/page-script-isolation`). Keep its helpers inside the function,
  since `toString()` carries nothing else, and pass values in as arguments.
- An Effect service that calls ports and decides with pure functions: a
  module outside the adapters too. It requires the ports of the repo and HTTP
  services and imports no I/O package, and an oracle owns it: only adapter files that pass
  the locks are left out of ownership, whatever directory holds the rest.

- The ports of repo and HTTP services: one `src/ports.ts` per package, each port
  an abstract `Context.Service<Orders, Shape>()(id)` with no `static layer` and
  no logic. A port that one workflow calls may sit beside that workflow
  instead. Do not create a file per port. No lint rule checks this.
- The live Layers: each adapter exports its own (`ordersLive`), and
  `src/live.ts` composes them into one `*Live` facade that the `service` or `ui`
  provides. Use static wiring there, which needs no oracle:

  ```ts
  // packages/orders/src/live.ts
  export const OrdersLive = Layer.mergeAll(ordersLive, receiptsLive);
  ```

- The public surface: a thin `src/index.ts` that re-exports the ports, the
  workflows, and `OrdersLive`, and declares nothing. With one adapter, skip
  `src/live.ts` and re-export `ordersLive` from `src/index.ts`.

When an adapter passes a B2 cap, extract the decision into a pure function an
oracle owns and call it from the adapter, or split a fat file along its
tables or endpoints. The finding lists each branch point by line and kind.
The caps catch mass, not every decision: a branch on a domain value
inside an adapter (a refusal reason, a status-to-reason map, a matching rule)
is a decision even under the cap, so move it out too. Ask the owner before
changing `Starship.ioWalls({ adapters: { maxBranches, maxFileBranches } })`.

The walls set strict oracle ownership. `shared`, `domain`, and `vendor`
packages are always strict: `starship oracle` fails on code no oracle owns,
and it leaves out exactly the adapter files that pass B1 and B2, page scripts
under `src/http/**`, and the directories that a package turns on: `src/reads/**`
with `domain: { reads: true }`, `src/schemas/**` with
`shared: { schemas: true }`, `src/parsers/**` with `vendor: { parsers: true }`,
and `src/drivers/**` with `vendor: { drivers: true }`. Every parser and every
schema needs a `*.contract.test.ts` in its directory that imports it
(`starship/require-parser-tests`, `starship/require-schema-tests`), and every read
model needs one under `src/reads/**` or `src/repo/**`
(`starship/require-read-tests`). A pure file
parked in `src/http/` or an adapter that grew decisions becomes owned on the
next run. `platform` and `tooling` packages opt in through
`Starship.oracle({ strict })` rules, whose `exclude` paths hold only thin
adapters:

```ts
Starship.oracle({
  strict: [{ packages: ["@acme/crypto"], exclude: ["src/kms.ts"] }],
}),
```

A `platform` or `tooling` package that holds an `*.oracle.test.*` file needs
such a rule (`starship/unstrict-oracles`).

Never point a `strict` rule at a package of another kind (the
config rejects it), and never widen `exclude` to make a run pass. Code that
cannot be owned yet waits under a `sunsets.yaml` entry with `waiveOwnership`
(the `sunsets` skill).

## Keep service and ui workspaces thin

No oracle owns a `service` or `ui` file, so no business or view-model state rule
may stay there. Presentation formatting, copy, and visual tokens may stay in `ui`.
`Starship.thinShell()` checks every production file of those workspaces:

- `starship/thin-shell` caps each function's cognitive complexity at 8 in
  `service` and `ui`. `if`, `switch`, loops, `catch`, and `?:` cost 1
  plus their nesting depth; `else`, `else if`, each change of `&&` or `||`,
  and labeled jumps cost 1. The finding lists each increment by line. In `.tsx`
  components, split conditional UI sections into focused subcomponents, keep
  presentation helpers in the `ui` workspace, and extract only business and
  view-model state rules into `shared`.
- `max-depth` allows 2 nested blocks. `starship/max-lines-per-function` allows
  60 lines, or 100 in a function that returns JSX.
- `starship/no-pure-modules-in-shell` rejects a non-JSX module of a `service`
  workspace, or under the `ui.serverPaths` of a `ui`, that exports functions
  while reaching no I/O, Effect service, `platform` package, browser adapter
  library, runtime global, or UI. Browser files outside `ui.serverPaths` pass
  unless `Starship.thinShell({ checkUiBrowserPureModules: true })` adds them.
  Async code and a module that composes two or more `domain` or `vendor`
  packages belong in the shell. React Native, Expo, and Nitro UI packages count
  as UI already. With `checkUiBrowserPureModules: true`, add repo-specific
  browser, WebGL/WASM, or native adapter packages to
  `Starship.thinShell({ browserPackages })` rather than turning the option off.

Fix all four in this order:

1. Simplify in place: return early, map over data, or split a private helper in
   the same file. Fold a pure module that one file uses back into that file.
   Stop here for a boot entrypoint, CLI flags, trivial wiring, or the
   presentation formatting, copy, and visual tokens of a `ui`.
2. Move what remains to the package its concern names
   ([Place code by its concern](#place-code-by-its-concern)), and have the shell
   call it. An oracle owns a rule in `domain` or `shared`, and in a `platform`
   package that a `strict` rule selects.

Never add an unused import to make a pure module look like a shell. Ask the
owner before raising a cap or adding a path budget, where the last budget that
matches a file wins:

```ts
Starship.thinShell({
  browserPackages: ["three", "lowlight"],
  budgets: [{ maxComplexity: 12, paths: ["apps/api/src/handlers/legacy/**"] }],
}),
```

### Second app: share one engine between web and mobile

A mobile app is a second `ui` workspace. Both apps import `shared` packages
and ui libraries only. Rules, state, and engines they share move to `shared`:

```ts
"@acme/model": { kind: "shared", targets: ["browser", "hermes"] },
"@acme/notes": { kind: "shared", targets: ["browser", "hermes"] },
"@acme/web": { kind: "ui", targets: ["browser"] },
"@acme/mobile": { kind: "ui", targets: ["hermes"] },
```

1. **Put the engine behind interfaces.** Declare each capability the apps
   implement differently (disk, clock, share sheet, text segmentation) as an
   abstract port in the shared package. The engine requires the ports, and an
   oracle runs it on in-memory Layers.

   ```ts
   // packages/notes/src/disk.ts
   export class Disk extends Context.Service<
     Disk,
     { readonly load: Effect.Effect<ReadonlyArray<string>> }
   >()("acme/Disk") {}
   ```

2. **Build the state atoms in the shared package.** `Atom` from
   `effect/reactivity` has no React in it. Export a function from the app's
   Layer to the atoms:

   ```ts
   // packages/notes/src/atoms.ts
   export const makeNotesAtoms = (disk: Layer.Layer<Disk>) => {
     const load = Effect.gen(function* () {
       const { load } = yield* Disk;
       return yield* load;
     });
     return { query: Atom.make(""), notes: Atom.runtime(disk).atom(load) };
   };
   ```

3. **Keep each app to adapters and thin hooks.** `apps/web` implements `Disk`
   with `@effect/wa-sqlite`, and `apps/mobile` with `expo-sqlite`. Each builds
   the atoms once and reads them in a hook with no decision in it:

   ```ts
   // apps/mobile/src/notes.ts
   const atoms = makeNotesAtoms(diskLive);
   export const useNotes = () => useAtomValue(atoms.notes);
   ```

Decide where a file of the first app goes before you copy it to the second:

| The file | Goes to |
| :--- | :--- |
| computes a view model, a filter, or a layout | `shared`, as a pure function |
| formats text for display, or holds copy or a visual token | the app, or a ui library when both apps render it |
| keeps state or orders steps, with no browser or native API | `shared`, as an atom or an engine function over ports |
| calls `document`, storage, `expo-*`, or `react-native` | the app, as an adapter for a port |
| is a component or a rendering hook that both apps can run | a ui library |
| is a hook that only reads an atom or returns JSX for one app | that app |

`no-pure-modules-in-shell` stays silent about a hook that holds rules, because
importing React exempts the file. Look for those files yourself: a hook with no
browser API in it usually holds logic for `shared`.

When `starship/runtime-targets` reports an API, such as `Intl.Segmenter` on
`hermes`, take it as a parameter or a port, or import a portable implementation
as a value. A polyfill that patches the global still fails.

### Share components between apps: ui libraries

When two or more apps render the same React components, put them in a `ui`
package that declares `ui: { library: true }`:

```ts
"@acme/buttons": { kind: "ui", ui: { library: true }, targets: ["browser"] },
"@acme/forms": { kind: "ui", ui: { library: true }, targets: ["browser"] },
"@acme/web": { kind: "ui", targets: ["browser"] },
"@acme/admin": { kind: "ui", targets: ["browser"] },
```

- A library imports `shared` packages and other libraries, never an app, a
  `domain`, a `vendor`, a `platform`, or a `service` (`starship/kind-matrix`).
  Take server data as props from the app that renders the component.
- Any file of an app may import a library, and `ui.allowServer` never lists it.
  A library declares no `serverPaths` and no `allowServer`.
- Libraries stay a DAG: when two need each other, move the part both use into a
  third library (`starship/cycle`).
- A library is a thin shell too: validation and view models go to `shared`,
  where an oracle owns them, while presentation formatting, copy, and visual
  tokens stay in the library, with contract tests beside them. List every
  runtime of its apps in `targets`.

Never copy a component between apps, and never declare a component package
`shared`: `starship/external-imports` bans React there.

### Local-first browser storage: pure query plans

Browser apps that run local SQLite (such as `@effect/sql-sqlite-wasm` in a Web
Worker) must not import ORMs in `ui` (`starship/db-no-orm-in-shells`) or keep
query-building logic inside browser `.ts` files, where no oracle owns it
(`starship/no-pure-modules-in-shell` reports them with
`checkUiBrowserPureModules: true`). Without that option,
`starship/shared-single-consumer` reports a `shared` function that one `ui`
alone uses, so list a plan module kept there for its oracle in
`Starship.deadCode({ allowSingleUiConsumer: ["packages/model/src/plans"] })`:

1. Build pure `{ sql, params }` query plans, migrations, and row decoders in a
   `shared` package (for example `@acme/model`), where strict oracle ownership
   checks every query shape and edge case.
2. Execute those plans inside a thin browser worker adapter in `ui`
   (`apps/web/src/device/worker.ts`) using `@effect/sql-sqlite-wasm` or the
   WASM driver.
3. Verify the SQL statements against a real SQLite engine in a contract test
   against an in-memory SQLite boundary.

### Shipped standalone zero-dependency scripts

A downloadable script served as a static asset for users or agents to run in
vanilla Node or Bun (for example `apps/agent/src/watch.mjs`) cannot import
Effect `Config`, `Effect.log`, or `HttpClient`:

- Exclude only that file in `Starship.ambientEnv({ allowPaths: ["apps/agent/src/watch.mjs"] })`
  instead of adding the whole service package to `allow`.
- List it in `Starship.deadCode({ entry: [...] })` when a bundler or server
  loads it as raw text rather than through a TypeScript import.
- Scope any remaining zero-dep runtime overrides (`no-console`,
  `starship-effect/no-raw-crypto`, `starship-effect/no-raw-fetch`) to that exact
  file in `Starship.oxlint({ overrides })`.

## Name test files by kind

Every test file names its kind in the segment before `.test.<ext>`, and the
kind decides where it may live (`oracle/require-oracle-tests`, on with
`Starship.oracle()`):

| File | Holds | Allowed in |
| :--- | :--- | :--- |
| `<name>.oracle.test.ts` | laws over pure behavior | every workspace except a `service`, a `ui`, or an E2E workspace |
| `<name>.contract.test.ts` | our code against a real boundary, or the presentation code in the browser files of a `ui` | `src/repo/**` and `src/http/**` of `domain` and `vendor`; `src/reads/**` of a `domain` with `domain: { reads: true }`; `src/schemas/**` of a `shared` with `shared: { schemas: true }`; `src/parsers/**` of a `vendor` with `vendor: { parsers: true }`; `src/drivers/**` of one with `vendor: { drivers: true }`; anywhere in a `service`, `ui`, `platform`, or `tooling`, but only under `ui.serverPaths` of a `ui` with `checkUiBrowserPureModules: true`; nowhere else in `shared` |
| `<name>.e2e.test.ts` | a running stack, driven from outside with `e2e` (`@e2e-dev/web`) | only an E2E workspace `Starship.e2e` lists (set `tests: ["tests/**/*.e2e.test.ts"]` in `e2e.config.ts`) |
| `<name>.testkit.ts` | fixtures, models, drivers, and fakes tests share | anywhere |

With `Starship.oracle({ features: true })`, an oracle file is named after a
feature, `<feature>.oracle.test.ts` or `<feature>.<part>.oracle.test.ts`, and
holds laws of that feature only (`oracle/law-feature`). The `## Features`
section of the package's `GLOSSARY.md` lists each one as `### <Feature Name>`
with a one-sentence summary. A `shared` contract package whose laws serve a
`domain` declares `featuresFrom: "@acme/orders"` and uses the features of that
package (`starship/features-from`).

A generic name such as `orders.test.ts` fails. In `domain`, `vendor`,
`shared`, `service`, and `ui` workspaces, a contract test reaches a real boundary itself
or through one testkit it imports (`starship/contract-boundary`); one that
reaches none states laws in an oracle file instead, in a package that may hold
one. Under `src/parsers/**` of a `vendor` with `vendor: { parsers: true }`, a
contract test imports a parser, runs it on saved fixtures, and reaches no
database or HTTP. Under `src/drivers/**` with `vendor: { drivers: true }`, a
value import of Playwright, Patchright, or Puppeteer is a boundary too. Under
`src/schemas/**` with `shared: { schemas: true }`, a contract test decodes and
encodes fixtures, and reaches no database or HTTP. Under `src/reads/**` with
`domain: { reads: true }`, it imports a read model or opens the package's `db`
slice, and reaches no HTTP. In the browser files of a `ui`, outside
`ui.serverPaths`, it imports a browser production file of that `ui`, loads no
file under `ui.serverPaths`, and reaches no database: put `format.contract.test.ts`
beside `format.ts`, and a test of server code under `ui.serverPaths`. With
`checkUiBrowserPureModules: true`, a `ui` contract test sits under
`ui.serverPaths` and reaches a real boundary. `platform` and `tooling`
contract tests are exempt, since their boundary is an SDK, a host runtime, or
the toolchain; the test-kind bans (`starship/no-module-mock`,
`starship/no-dom-render-tests`, `starship/no-real-timers-in-tests`) and
`oracle/require-oracle-tests` still apply to them. A testkit registers no test, and no production file outside
`tooling` imports a test file or a testkit (`starship/no-test-imports`): move
a value both sides need into a production module. Test files and testkits are
exempt from `fileSize` budgets, `allowedPaths`, and
`starship/no-junk-drawer-files`.

## Split work across parallel agents

- Branch every subagent from a commit where `starship check` passes whenever
  possible. Finish or delete unused shared components and broken doc links in the
  foundation commit first, so every finding a subagent sees is its own.
- When the shared commit still has findings, put its SHA in each brief. The
  subagent runs `bunx starship check --fast --since <commit>`, which labels each
  finding `[new]` or `[inherited]` and exits 0 when none is new. It fixes the
  `[new]` findings and leaves the `[inherited]` ones to the lead agent.
- After merging the slices, the lead agent runs `bunx starship check` without
  `--since`. CI does too.

## Rule index

Run `starship explain <rule-id>` for a rule's reason, its fixes ranked
`[safe]`, `[care]`, and `[person]`, and an example. `starship explain` with no
id lists every rule, and `starship explain kinds` prints the kind matrix.

- `starship/kind-matrix`, `starship/domain-vendor-isolation`, `starship/wire-isolation`
- `starship/boundary-imports` (lint: imports across workspaces)
- `starship/import-zone`, `starship/shadowed-zone`, `starship/allowed-paths`
- `starship/tsconfig-missing`, `starship/tsconfig-floor`
- `starship/unstrict-oracles`
- `starship/dead-file`, `starship/unused-export`, `starship/shared-single-consumer`
- `starship/file-size`, `starship/no-junk-drawer-files`, `starship/thin-shell`,
  `starship/max-lines-per-function`, `starship/no-pure-modules-in-shell`
- `starship/external-imports` (UI and HTTP server frameworks stay in `service`
  and `ui`; `Starship.externalImports([], { allowFrameworks })` lists exceptions)
- `starship/runtime-targets` (APIs a declared runtime lacks)
- `starship/io-imports`, `starship/no-db-reexport`, `starship/adapter-imports`, `starship/adapter-io`,
  `starship/adapter-branches`, `starship/driver-io`, `starship/page-script-isolation`
- `oracle/require-oracle-tests`, `oracle/law-feature`, `starship/features-from`,
  `starship/no-test-imports`, `starship/contract-boundary`,
  `starship/require-parser-tests`, `starship/require-read-tests`,
  `starship/require-schema-tests`, `starship/schema-module-only`,
  `starship/oracle-purity`
- `starship/consistent-type-definitions`
