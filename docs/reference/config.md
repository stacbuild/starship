# Configuration reference

A repository declares its architecture once, in a root `starship.config.ts` that default-exports
`Starship.define(...)`. Starship compiles its Oxlint config directly from the same file into
`node_modules/.starship/`. No `package.json` carries a `"starship"` block, and no separate
`oxlint.config.ts` is needed.

The shapes below are the input types of the Effect Schemas in `src/core/schema.ts`,
`src/core/packs.ts`, and `src/lint/config.ts`. `Starship.define` decodes the input at load time and rejects unknown keys.

## starship.config.ts

```ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/api": { kind: "service" },
      "@acme/orders": { kind: "domain", db: "orders" },
      "@acme/db": { kind: "platform" },
    },
    globs: { "tooling/*": { kind: "tooling" } },
  },
  packs: [Starship.core(), Starship.database({ package: "@acme/db" }), Starship.context()],
});
```

```ts
type StarshipConfigInput = {
  readonly workspaces: {
    readonly packages: Record<PackageName, WorkspaceDecl>;
    readonly globs?: Record<RelativePath, WorkspaceDecl>;
  };
  readonly packs: ReadonlyArray<Pack>;
};

type Kind = "service" | "ui" | "domain" | "vendor" | "platform" | "shared" | "tooling";
```

`PackageName` is a lowercase npm name such as `@acme/orders`. `RelativePath` is a path with no
leading `/`, no drive letter, and no `..` segment. A path may be a file, a directory, or a glob.

`Starship.define` fails when:

- `packs` holds neither `Starship.core()` nor `Starship.boundaries()`, or names a pack more than
  once;
- a workspace declares `db` without `Starship.database()` in `packs`;
- `db` sits on a kind other than `domain` or `vendor`, `ui` on a kind other than `ui`, or `wire` on a kind other than `shared`;
- `ui` sets `library` to anything but `true`, or beside `serverPaths` or `allowServer`;
- `targets` sits on a kind other than `shared` or `ui`, is empty, or names an unknown runtime;
- a zone name repeats, or `allowZones` or `denyZones` names an undeclared zone;
- a custom rule id repeats, starts with `starship/`, or denies an empty list;
- an `externalImports` ban lists no package, or a package or module pattern is malformed;
- an oracle `strict` rule names neither `kind` nor `packages`, or selects a workspace other
  than a `platform` or `tooling` one by kind or by name (`shared`, `domain`, and `vendor` are always
  strict, and `service` and `ui` hold no oracle tests; see [Strict ownership](#strict-ownership));
- an active `Starship.e2e` workspace is not declared or is not kind `tooling`, its `coverage` names an undeclared package, or a disabled `Starship.e2e` omits `why`.

## Workspaces

```ts
type WorkspaceDecl = {
  readonly kind: Kind;
  readonly db?: string;
  readonly ui?:
    | { readonly serverPaths: [RelativePath, ...RelativePath[]]; readonly allowServer: ReadonlyArray<PackageName> }
    | { readonly library: true };
  readonly platform?: { readonly serviceOnly?: boolean };
  readonly vendor?: { readonly parsers?: boolean; readonly drivers?: boolean };
  readonly wire?: boolean;
  readonly targets?: [RuntimeTarget, ...RuntimeTarget[]];
  readonly zones?: ReadonlyArray<ZoneRule>;
  readonly allowedPaths?: [RelativePath, ...RelativePath[]];
  readonly featuresFrom?: PackageName;
};

type RuntimeTarget = "node" | "workerd" | "browser" | "hermes";

type ZoneRule = {
  readonly name: string;
  readonly paths: [RelativePath, ...RelativePath[]];
  readonly allowZones?: ReadonlyArray<string>;
  readonly denyZones?: ReadonlyArray<string>;
  readonly allowExternal?: boolean;
};
```

| Field | Meaning |
| :--- | :--- |
| `kind` | The workspace's layer. Dependencies point down: `service` -> `domain` or `vendor` -> `platform` -> `shared`, and `ui` -> ui library -> `shared`. Only `tooling` depends on a `service` or an app `ui`. `tooling` serves every kind from `devDependencies` and tests. |
| `db` | The database slice a `domain` or stateful `vendor` owns. It needs `Starship.database()`. |
| `ui` | On kind `ui`, one of two shapes. `{ serverPaths, allowServer }` is for an app with its own thin server: files under `serverPaths` may import the packages `allowServer` lists, besides `shared` and ui library packages. `{ library: true }` marks components that several apps share (see [UI libraries](#ui-libraries)). A `ui` without it is an app that runs only on the client, in a browser or on a phone, and imports only `shared` and ui library packages. |
| `platform` | On kind `platform`, `{ serviceOnly: true }` keeps the package out of `domain`, `vendor`, `shared`, and other `platform` packages (see [Service-only platform packages](#service-only-platform-packages)). Without it, or with `serviceOnly: false`, every kind above `platform` may depend on the package. |
| `domain` | On kind `domain`, `{ reads: true }` has contract tests check read models under `src/reads/**` instead of oracles (see [Domain reads](#domain-reads)). Without it, or with `reads: false`, strict ownership covers that directory like the rest of the package. |
| `shared` | On kind `shared`, `{ schemas: true }` has contract tests check schemas under `src/schemas/**` instead of oracles (see [Shared schemas](#shared-schemas)). Without it, or with `schemas: false`, strict ownership covers that directory like the rest of the package. |
| `vendor` | On kind `vendor`, `{ parsers: true }` has fixture contract tests check `src/parsers/**` instead of oracles (see [Vendor parsers](#vendor-parsers)). `{ drivers: true }` does the same for browser and web-protocol drivers under `src/drivers/**` (see [Vendor drivers](#vendor-drivers)). A package may set both. Without a field, or with `false`, strict ownership covers that directory like the rest of the package. |
| `wire` | On kind `shared`, marks a wire contract package (HTTP API, MCP, or events). Only `service`, `ui`, `tooling`, and other `wire` packages may depend on or import it (`starship/wire-isolation`). |
| `targets` | On kind `shared` or `ui`, the runtimes the code runs on. Lint rejects an API one of them lacks (`starship/runtime-targets`, see [Runtime targets](#runtime-targets)). Without it, nothing checks runtime APIs. |
| `zones` | Internal layers by package-relative path. A zone imports only the zones in `allowZones` when set, never those in `denyZones`, and with `allowExternal: false` no file outside every zone. Lint checks relative imports, `tsconfig.json` `paths` aliases, and `#` subpath imports (`starship/import-zone`). A file belongs to the first zone that holds it (see [Precedence](#precedence)). |
| `allowedPaths` | The only package-relative paths a linted non-test file may live under (`starship/allowed-paths`). |
| `featuresFrom` | The workspace whose `GLOSSARY.md` lists the features of this workspace's laws (see [Law features](#law-features)). It names another declared workspace that has no `featuresFrom` of its own (`starship/features-from`). |

Discovery reads the root `package.json` `"workspaces"` field. Every discovered workspace must
match one declaration (`starship/undeclared-workspace`), every `packages` key must name a
discovered workspace (`starship/stale-workspace`), and every glob must match a workspace
directory (`starship/unused-glob`). An exact `packages` entry wins over globs; a workspace that
two globs match and no `packages` entry names fails `starship/ambiguous-glob`.

**Single-package repository.** A root `package.json` without `"workspaces"` is one workspace at
directory `.`. Declare it by its package name, and split it with `zones` and `allowedPaths`:

```ts
export default Starship.define({
  workspaces: {
    packages: {
      "acme-api": {
        kind: "service",
        allowedPaths: ["src", "*.config.ts"],
        zones: [
          { name: "http", paths: ["src/http"], allowZones: ["orders"] },
          { name: "orders", paths: ["src/orders"], allowZones: [] },
        ],
      },
    },
  },
  packs: [Starship.core()],
});
```

## UI libraries

Several apps can share React components, which `shared` packages must not hold. Put them in a `ui`
package that declares `ui: { library: true }`:

```ts
"@acme/model": { kind: "shared", targets: ["browser"] },
"@acme/buttons": { kind: "ui", ui: { library: true }, targets: ["browser"] },
"@acme/forms": { kind: "ui", ui: { library: true }, targets: ["browser"] },
"@acme/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: ["@acme/orders"] } },
"@acme/admin": { kind: "ui" },
```

| Package | May depend on | Who may depend on it |
| :--- | :--- | :--- |
| App `ui` | ui library and `shared` packages; under `serverPaths`, also the `allowServer` packages | `tooling` |
| UI library | other ui library packages and `shared` packages | `ui` and `tooling` |

- An app imports a library from any file, browser or server, and `allowServer` never lists it.
- An app that depends on an app, a library that depends on an app or on a `domain`, `vendor`,
  `platform`, or `service`, and a `service` that depends on a library fail `starship/kind-matrix`.
- Libraries that depend on each other in a circle fail `starship/cycle`.
- A library is still a `ui`: `Starship.thinShell()` caps its functions, and sends its pure modules to
  `shared` only with `checkUiBrowserPureModules: true`. Contract tests check its formatting and
  tokens, unless that option is on: then it holds no tests. `targets` limits the runtime APIs it
  calls.
- `starship next` asks for `Starship.e2e()` only when the repository has a `service`, an app `ui`, or
  an E2E workspace. A library has no page of its own to drive.

## Domain reads

A `domain` package often holds read models: queries and projections that shape rows for one page or
report. They change with that page, so they are no product law for `oracles.lock`. Declare
`domain: { reads: true }` and keep them under `src/reads/`:

```ts
"@acme/orders": { kind: "domain", db: "orders", domain: { reads: true } },
```

| Rule | Under `src/reads/**` |
| :--- | :--- |
| [Strict ownership](#strict-ownership) | Asks for no oracle there. The rest of the package still needs one. |
| `starship/oracle-purity` | Fails an oracle whose `owns` names a read model. |
| `starship/require-read-tests` | Fails a production file with runtime code that no `*.contract.test.*` file under `src/reads/**` or `src/repo/**` imports, directly or through other files of the package. |
| `oracle/require-oracle-tests` | Allows contract tests there, besides `src/repo/**` and `src/http/**`. |
| `starship/contract-boundary` | Asks a contract test there to import a read model, directly or through one testkit, or to open the database, which fails unless the package declares `db`. HTTP always fails. |
| `starship/io-imports` | Fails a value import of a database or HTTP module. A row type from the database schema passes. |
| `starship/adapter-imports` | Lets a read model import the core and other read models, never `src/repo/**` or `src/http/**`. No core or oracle file imports a read model back, directly or through `src/index.ts` or `src/live.ts`. Type-only imports count. |
| `starship-effect/domain-core-imports`, `starship-effect/no-domain-mutable-state`, `starship-effect/immutable-domain-signatures` | Hold read models to the rules of the `domain` core, with `Starship.effect()`. |

Keep the query in `src/repo/**`, which may import the projection from `src/reads/**`. Keep a business
rule in the core, where an oracle owns it, and import it from the read model.

`domain` on any other kind fails to load.

## Shared schemas

A `shared` package that holds the payload schemas of an API repeats what a contract says. Declare
`shared: { schemas: true }` and keep those schemas under `src/schemas/`:

```ts
"@acme/model": { kind: "shared", shared: { schemas: true } },
```

| Rule | Under `src/schemas/**` |
| :--- | :--- |
| [Strict ownership](#strict-ownership) | Asks for no oracle there. The rest of the package still needs one. |
| `starship/schema-module-only` | Lets a production file export only types, re-exports, schemas, arrow functions that return a schema, curried runners such as `Schema.decodeUnknownOption(Fee)`, and plain constants. It fails an exported function, service, Layer, or Effect. From its own package, the file imports only `src/schemas/**` and files that hold only types. |
| `starship/require-schema-tests` | Fails a production file with runtime code that no `*.contract.test.*` file under `src/schemas/**` imports, directly or through other files of the package. |
| `starship/oracle-purity` | Fails an oracle whose `owns` names a schema file. |
| `oracle/require-oracle-tests` | Allows contract tests there, and nowhere else in the package. |
| `starship/contract-boundary` | Asks a contract test there to import a schema, directly or through one testkit, and fails one that reaches a database or HTTP. Reading a saved fixture with `node:fs` passes. |

A helper that only a schema needs, such as the predicate of `Schema.makeFilter`, stays private in the
file. A rule that other code calls belongs outside `src/schemas/**`, where an oracle owns it.

`shared` on any other kind fails to load.

## Vendor parsers

A `vendor` package that reads other sites holds many pure parsers of HTML, JSON-LD, GraphQL, PDF, or
email. Each one follows a page that its owner can change, so it is no product law for `oracles.lock`.
Declare `vendor: { parsers: true }` and keep those parsers under `src/parsers/`:

```ts
"@acme/sellers": {
  kind: "vendor",
  vendor: { parsers: true },
  zones: [
    { name: "humanitix", paths: ["src/parsers/humanitix"], allowZones: ["common"] },
    { name: "shopify", paths: ["src/parsers/shopify"], allowZones: ["common"] },
    { name: "common", paths: ["src/_shared"], allowZones: [] },
  ],
},
```

| Rule | Under `src/parsers/**` |
| :--- | :--- |
| [Strict ownership](#strict-ownership) | Asks for no oracle there. The rest of the package, such as `src/_shared/**` and `src/index.ts`, still needs one. |
| `starship/oracle-purity` | Fails an oracle whose `owns` names a parser. |
| `starship/require-parser-tests` | Fails a production file with runtime code that no `*.contract.test.*` file under `src/parsers/**` imports, directly or through other files of the package. |
| `oracle/require-oracle-tests` | Allows contract tests there, besides `src/repo/**` and `src/http/**`. |
| `starship/contract-boundary` | Asks a contract test there to import a parser, directly or through one testkit, and fails one that reaches a database or HTTP. Reading a saved fixture with `node:fs` passes. |
| `starship/io-imports`, `starship/adapter-imports` | Fail every I/O import and every import of `src/http/**` or `src/repo/**`, types included. |
| `starship-effect/domain-core-imports`, `starship-effect/no-domain-mutable-state`, `starship-effect/immutable-domain-signatures` | Hold parsers to the rules of a `domain` core, with `Starship.effect()`. Third-party packages, such as `cheerio`, and ports from `platform` and `shared` packages pass. |

`vendor` on any other kind fails to load.

## Vendor drivers

A `vendor` package that steers a checkout, a seat map, or another live site holds imperative
Playwright and web-protocol code. No oracle can own it, and it does more than one `src/http/` adapter
may. Declare `vendor: { drivers: true }` and keep that code under `src/drivers/`:

```ts
"@acme/sellers": {
  kind: "vendor",
  vendor: { parsers: true, drivers: true },
},
```

| Rule | Under `src/drivers/**` |
| :--- | :--- |
| [Strict ownership](#strict-ownership) | Asks for no oracle there. The rest of the package still needs one. |
| `starship/oracle-purity` | Fails an oracle whose `owns` names a driver. |
| `starship/driver-io` | Fails a production file that reaches no driver I/O, itself or through files under `src/drivers/**` and `src/http/**` that it value-imports. Driver I/O is the HTTP set of [ioWalls](#iowalls), `fetch`, `XMLHttpRequest`, `WebSocket`, another `vendor` workspace, a [page script](#page-scripts), or `playwright`, `patchright`, `puppeteer`, their `-core` packages, or an [`httpPackages`](#iowalls) entry, whose type-only imports count too. A file that declares only types passes. |
| `starship/io-imports` | Lets drivers speak HTTP and still fails the database. |
| `starship/adapter-imports` | Keeps drivers out of the core, `src/parsers/**`, and oracles, as it does `src/http/**`. A driver and `src/http/**` may import each other; a driver and `src/repo/**` may not. Type-only imports count. |
| `starship/adapter-io`, `starship/adapter-branches` | Do not apply: a driver has no branch cap. |
| `oracle/require-oracle-tests` | Allows contract tests there, besides `src/repo/**` and `src/http/**`. |
| `starship/contract-boundary` | Counts a value import of one of those browser packages as a boundary, and fails a test that reaches the database unless the package declares `db`. |

Keep a pure parser in `src/parsers/**` and a rule in the package's core, and import both from the
driver. Neither can hide in `src/drivers/**`, because `starship/driver-io` fails a file with no I/O.

## Page scripts

Playwright serializes a function with `toString()` and runs it in a remote browser page. That
function cannot use `effect` or any other import of the repository, and it needs `fetch`, timers, and
`document`. Put it in a file named `<name>.page-script.ts`, `.mts`, or `.cts`:

```ts
// packages/sellers/src/drivers/cart.page-script.ts
export const readCart = async () => (await fetch("/cart.js")).text();

// packages/sellers/src/drivers/cart.ts
import type { Page } from "playwright";
import { readCart } from "./cart.page-script.ts";

export const cartOf = (page: Page) => Effect.tryPromise(() => page.evaluate(readCart));
```

`starship/page-script-isolation` runs in every config and holds these files to two limits:

- **Place:** a `platform` or `tooling` package, `src/http/**` of a `vendor`, or `src/drivers/**` of a
  `vendor` that declares `vendor: { drivers: true }`. Any other place fails.
- **Imports:** `import type`, and relative imports of other page scripts. Every other value import,
  re-export, `import()`, and `require()` fails. Pass values in as arguments of `page.evaluate`.

In exchange, a page script is free of the rules that native browser code breaks:

| Check | In a page script |
| :--- | :--- |
| `starship-effect/no-raw-fetch`, `no-raw-crypto`, `no-ambient-time-or-random`, `prefer-effect-stdlib`, `no-manual-tag-comparison`, `no-manual-tagged-construction`, `prefer-effect-match` | Pass. |
| `starship/io-imports`, `starship/adapter-io`, `starship/adapter-branches`, `starship/driver-io` | Pass. |
| [Strict ownership](#strict-ownership) | Leaves out page scripts under `src/http/**`, and under `src/drivers/**` with `drivers: true`. |
| `unicorn/consistent-function-scoping` | Off, because a helper moved out of the function is missing after `toString()`. |
| Fifteen Effect diagnostics, such as `globalFetch` and `asyncFunction` | Off in the presets (see [Effect overrides in tests and page scripts](#effect-overrides-in-tests-and-page-scripts)). |

A `.page-script.tsx` or `.page-script.js` file is not a page script.

## Service-only platform packages

A `domain` may use any `platform` package, so an error reporter or a worker runtime there pulls
retries, polling, and reporting into domain code and into its oracle laws. Declare
`platform: { serviceOnly: true }` on such a package:

```ts
"@acme/observability": { kind: "platform", platform: { serviceOnly: true } },
"@acme/worker-runtime": { kind: "platform", platform: { serviceOnly: true } },
"@acme/db": { kind: "platform" },
"@acme/membership": { kind: "domain", db: "membership" },
"@acme/worker": { kind: "service" },
"@acme/web": {
  kind: "ui",
  ui: { serverPaths: ["src/server"], allowServer: ["@acme/membership", "@acme/observability"] },
},
```

| Who depends on it | Allowed |
| :--- | :--- |
| `service`, `tooling` | Yes |
| Another `serviceOnly` platform package | Yes |
| App `ui` | Only files under `ui.serverPaths`, and only when `ui.allowServer` lists it |
| `domain`, `vendor`, `shared`, a `platform` package without `serviceOnly`, a ui library | No |

- A blocked edge fails `starship/kind-matrix`. A browser file, or a `ui` that does not list the
  package, fails `starship/ui-browser-boundary`.
- `devDependencies` and test files follow the same edges: a `domain` test cannot import the package.
- The package itself depends on what any `platform` may use: `shared` and `platform` packages.
- `platform` on any other kind fails to load.

When a `domain` needs one of these packages, return a typed failure or a value from the `domain`, and
let the `service` that calls it retry or report.

## Runtime targets

A package that web and mobile apps share passes every type check and still crashes on a phone when
Hermes lacks an API it calls. Declare where the package runs:

```ts
"@acme/model": { kind: "shared", targets: ["browser", "hermes"] },
"@acme/mobile": { kind: "ui", targets: ["hermes"] },
```

`starship/runtime-targets` then rejects a global or a static API that any declared runtime lacks.

| Target | Means | Examples it lacks |
| :--- | :--- | :--- |
| `hermes` | Hermes with the globals React Native adds | `Intl.Segmenter`, `Intl.PluralRules`, `Intl.RelativeTimeFormat`, `Intl.ListFormat`, `Temporal`, `Array.fromAsync`, `crypto`, `WebAssembly`, `ReadableStream`, `document`, `Buffer` |
| `browser` | A browser page | `Buffer`, `process`, `setImmediate`, `__dirname`, `HTMLRewriter` |
| `node` | Node.js | `document`, `DOMParser`, `Worker`, `requestAnimationFrame`, `HTMLRewriter` |
| `workerd` | Cloudflare Workers | `document`, `DOMParser`, `Worker`, `requestAnimationFrame`, `__dirname` |

- The rule reads production files. Tests, testkits, and files under `ui.serverPaths` pass.
- A type, a `typeof` check, `process.env`, and a value imported under the same name pass. A use
  behind a `typeof` check still fails: take the capability as a parameter instead.
- A polyfill that patches the global still fails. Import the implementation as a value.
- The rule sees `Intl.Segmenter`, `globalThis.Intl.Segmenter`, and `const { Segmenter } = Intl`. It
  does not see instance methods, such as `Array.prototype.toSorted`, or option values.
- In `shared` packages, `starship/io-imports` reports `document`, `window`, `navigator`, storage,
  and `XMLHttpRequest`, with or without `targets` (see [ioWalls](#iowalls)).

## Precedence

Zones and budgets resolve overlapping paths in opposite directions:

| Setting | Which entry applies to a file | Order to declare |
| :--- | :--- | :--- |
| `zones` | The first zone, in declaration order, whose paths hold the file | Specific before broad. `starship check` reports a zone path that an earlier zone already holds entirely (`starship/shadowed-zone`). |
| `fileSize`, `thinShell` budgets | The last budget whose paths match the file | Broad first, exceptions after it |

```ts
zones: [
  { name: "device", paths: ["src/web/device"], allowZones: [] },
  { name: "web", paths: ["src/web"], allowZones: ["device"] },
],
```

Declared the other way round, `web` would hold every file under `src/web/device`, and the
`device` zone would never apply.

## Packs

Packs are plain data; each appears at most once. `packs` holds `Starship.core()`, which turns on
every pyramid rung, or `Starship.boundaries()`, the first rung, and the other rungs the repository
is ready for.

| Builder | Input type |
| :--- | :--- |
| `Starship.core()` | none |
| `Starship.boundaries()` | none |
| `Starship.tsconfig(options?)` | `{ relax?: ReadonlyArray<RelaxableFlag>; exclude?: ReadonlyArray<RelativePath> }` |
| `Starship.lintBugs(options?)` | `{ typeAware?: boolean }` |
| `Starship.lintStyle()` | none |
| `Starship.deadCode(options?)` | `{ entry?: ReadonlyArray<RelativePath>; ignore?: ReadonlyArray<RelativePath>; exports?: boolean; types?: boolean; packageExports?: "public" \| "internal"; allowSingleUiConsumer?: ReadonlyArray<RelativePath> }` |
| `Starship.testing(options?)` | `{ testBlocks?: ReadonlyArray<string> }` |
| `Starship.prose(options?)` | `{ exclude?: ReadonlyArray<RelativePath>; comments?: boolean }` |
| `Starship.database(options)` | `{ package: PackageName; schemaPrefix?: string; runtimeSubpath?: string; allowedSubpaths?: ReadonlyArray<string>; banOrmInShells?: ReadonlyArray<PackageName> }` |
| `Starship.effect(options?)` | `{ hosts?: ReadonlyArray<PackageName>; banVendorTransport?: boolean; deterministicKinds?: ReadonlyArray<Kind> }` |
| `Starship.ambientEnv(options?)` | `{ envModules?: ReadonlyArray<{ source: string; imports: [string, ...string[]] }>; allow?: ReadonlyArray<RuleSelector>; allowPaths?: ReadonlyArray<RelativePath> }` |
| `Starship.oracle(options?)` | `{ testHarnesses?: ReadonlyArray<PackageName>; contractBoundaries?: ReadonlyArray<ModulePattern>; allowEmbeddedSqlite?: ReadonlyArray<PackageName>; strict?: ReadonlyArray<OracleStrictRule>; lock?: false \| { file?: RelativePath; exclude?: [string, ...string[]] }; maxStatementChars?: false \| number; banFakeAttribution?: boolean; maxWords?: number; allowTerms?: ReadonlyArray<string>; features?: boolean }` |
| `Starship.ioWalls(options?)` | `{ httpPackages?: ReadonlyArray<ModulePattern>; adapters?: { maxBranches?: number; maxFileBranches?: number } }` |
| `Starship.e2e(options)` | `{ workspaces: [PackageName, ...PackageName[]]; allowImports?: ReadonlyArray<ModulePattern>; coverage?: false \| E2eCoverage } \| { disabled: true; why: string }` |
| `Starship.thinShell(options?)` | `{ serviceMaxComplexity?: number; uiMaxComplexity?: number; maxDepth?: number; maxLinesPerFunction?: number; maxLinesPerJsxFunction?: number; budgets?: [{ maxComplexity: number; paths: [RelativePath, ...RelativePath[]] }, ...]; checkUiBrowserPureModules?: boolean; browserPackages?: ReadonlyArray<PackagePattern> }` |
| `Starship.fileSize(options?)` | `{ budgets?: [{ max: number; paths: [RelativePath, ...RelativePath[]] }, ...] }` |
| `Starship.sunsets(options?)` | `{ file?: RelativePath }` |
| `Starship.papercuts(options?)` | `{ file?: RelativePath }` |
| `Starship.context(options?)` | `{ agentsMaxLines?: number; contextMapMaxLines?: number; domainGlossaryMaxLines?: number; allowMarkdown?: ReadonlyArray<string> }` |
| `Starship.rules(rules)` | `[CustomRule, ...CustomRule[]]` |
| `Starship.oxlint(options?)` | `{ ignorePatterns?: ReadonlyArray<RelativePath>; rules?: Record<string, RuleEntry>; overrides?: ReadonlyArray<OxlintOverride> }` |
| `Starship.externalImports(bans, options?)` | `ReadonlyArray<{ packages: [PackagePattern, ...PackagePattern[]]; from: RuleSelector; why: string; allowTests?: boolean }>` and `{ allowFrameworks?: [FrameworkException, ...FrameworkException[]] }` |

```ts
type RuleSelector = PackageName | { readonly kind: [Kind, ...Kind[]] };

type FrameworkException = {
  readonly packages: [PackagePattern, ...PackagePattern[]];
  readonly from: RuleSelector;
  readonly why: string;
};

type RelaxableFlag =
  | "noUncheckedIndexedAccess"
  | "exactOptionalPropertyTypes"
  | "verbatimModuleSyntax"
  | "isolatedModules"
  | "noImplicitOverride"
  | "noFallthroughCasesInSwitch";

type OracleStrictRule = {
  readonly kind?: [Kind, ...Kind[]];
  readonly packages?: [PackageName, ...PackageName[]];
  readonly exclude?: [RelativePath, ...RelativePath[]];
};

type E2eCoverage = {
  readonly api?: { readonly package: PackageName };
  readonly routes?: { readonly package: PackageName; readonly dir?: RelativePath };
  readonly unions?: ReadonlyArray<{ readonly package: PackageName; readonly export: string }>;
  readonly exempt?: ReadonlyArray<{ readonly target: string; readonly why: string }>;
};
```

Every number is a positive integer. A `PackagePattern` matches the package name of an import
specifier (see [rules](#rules)). A `ModulePattern` is a package pattern followed by optional
`/`-separated subpath segments, such as `@acme/testing/postgres` or `effect/unstable/sql`; it
matches that module and every subpath below it, and `*` matches within one segment.

### Pyramid packs

The seven pyramid packs each own one rung of the policy: a disjoint set of lint rules or one
`starship check` step. `packLayers(config)` resolves them for every consumer.

| Pack | Owns | Defaults |
| :--- | :--- | :--- |
| `boundaries` | The `dag` step (kind matrix, cycles, isolation, coverage, db rules, UI server paths, custom rules on manifest edges, shadowed zones) and the lint rules `starship/boundary-imports`, `import-zone`, `allowed-paths`, and `no-quarantined-imports` | none |
| `tsconfig` | The `tsconfig` step | `relax: []`, `exclude: []` |
| `lintBugs` | The bug lint rules: correctness, soundness bans (`no-explicit-any`, `no-non-null-assertion`, `no-unsafe-*`), `eqeqeq`, React correctness and the hook rules, and every rule that needs type information | `typeAware: true` |
| `lintStyle` | The style lint rules, including `starship/consistent-type-definitions` and `starship/no-junk-drawer-files`. None needs type information. | none |
| `deadCode` | The `deadcode` step | `entry: []`, `ignore: []`, `exports: true`, `types: true`, `packageExports` by the `"private"` field |
| `testing` | The test-integrity and anti-tautology rules in the test-file and testkit overrides, and `starship/no-vitest` in every file | `testBlocks: []` |
| `prose` | The `prose` step and the lint rule `starship/no-prose-comments` | `exclude: []`, `comments: true` |

Every config also gets the lint base: `categories: { correctness: "off" }`, the upstream `env`,
`reportUnusedDisableDirectives: "error"`, the ignore patterns, and the `starship` JS plugin.
Starship computes the native `plugins` list from every enabled rule, including `Starship.oxlint`
rules and overrides, so a rule never sits in a plugin the config leaves out.

### core

`Starship.core()` takes no options and stands for every pyramid pack at its defaults, so a config
that names it keeps up with rungs a later Starship version adds. An explicit pyramid pack beside it
replaces that one rung's defaults:

```ts
packs: [Starship.core(), Starship.deadCode({ exports: false })],
```

### boundaries

The first rung, with no options. It is the only pyramid pack `Starship.define` accepts in place of
`Starship.core()`, since the `workspaces` table already declares the kinds it enforces. With only
`boundaries`, `starship lint` runs the boundary rules and skips type information.

### tsconfig

Turns on the `tsconfig` step. It checks every tracked `tsconfig.json` and `tsconfig.*.json` under a
declared workspace, nested ones included, minus `exclude` and `node_modules/`:

| Rule | Reports |
| :--- | :--- |
| `starship/tsconfig-missing` | A declared workspace holds a `.ts`, `.tsx`, `.mts`, or `.cts` file and no `tsconfig.json`. |
| `starship/tsconfig-unresolved` | A tsconfig or a file its `extends` chain names cannot be read, parsed, or resolved, or the chain cycles. |
| `starship/tsconfig-floor` | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, `noImplicitOverride`, or `noFallthroughCasesInSwitch` does not resolve to `true` and `relax` does not list it, or a strict sub-flag such as `strictNullChecks` resolves to `false`. |
| `starship/tsconfig-effect-plugin` | With `Starship.effect()`: the resolved `@effect/language-service` plugin is missing, disables diagnostics or suggestions, ignores exit codes, omits or weakens any required rule below `error` (139 rules for `ui` and `tooling`; 149 rules for all other kinds), or weakens them in `overrides`. See [Effect overrides in tests and page scripts](#effect-overrides-in-tests-and-page-scripts). |

`extends` may be a string or an array; package specifiers resolve through `exports`.
`compilerOptions` merge child over parent, and each finding names the file in the chain that set
the value. The `@effect/language-service` plugin merges as `effect-tsgo` merges it; see
[How the Effect plugin merges](#how-the-effect-plugin-merges). `strict` and its sub-flags never
relax; record each relaxed flag in `sunsets.yaml` with the trigger that removes it. Target, lib, module, paths, and emit settings stay the host's.

To enable `Starship.effect()` before every tsconfig has the plugin, record a sunset whose `waiveLint`
names `starship/tsconfig-effect-plugin` for a tsconfig, a directory, or a glob:

```yaml
- id: legacy-effect-plugin
  paths: [contexts]
  reason: The contexts add the Effect plugin one package at a time.
  trigger:
    kind: state
    check: Every tsconfig.json under contexts extends @stacbuild/starship/effect/tsconfig.json.
  expires: "2027-03-31"
  waiveLint:
    - rule: starship/tsconfig-effect-plugin
      path: contexts/**
  remove: Extend the Effect preset in each tsconfig.json, then delete this entry.
  owner: platform-team
```

While the entry is active, the finding is a `!` warning that names it. The other three rules and
`starship typecheck` still fail on those tsconfigs. `exclude` is broader: it takes a tsconfig out of
all four rules and out of `starship typecheck`.

#### How the Effect plugin merges

A tsconfig that sets the `@effect/language-service` plugin merges it into the plugin it extends:

| Field | Result |
| :--- | :--- |
| `diagnosticSeverity` | Merged rule by rule; the child wins. |
| `overrides` | The child's entries follow the parent's. |
| Any other field, `allowedUnstableApis` included | The child's value replaces the parent's. To add an API to a preset's list, repeat the list. |

In an `extends` array, a later entry that sets the plugin in its own file merges only the fields that
file writes. A later entry that only inherits the plugin replaces the earlier entry's plugin, with its
`overrides`. `@stacbuild/starship/effect/tsconfig.json` only inherits it, so list that preset last to
drop a legacy plugin. `@stacbuild/starship/effect/tsconfig.hybrid.json` sets it, so a legacy entry's
`overrides` stay active; remove them from the legacy file.

#### Effect overrides in tests and page scripts

An `overrides` entry may set `strictEffectProvide` and `asyncFunction` below `error` when `include` is
a non-empty array and every glob in it ends in `.test` or `.testkit` plus `.ts`, `.tsx`, `.mts`, or
`.cts`. The Effect presets ship such an entry for `.ts` and `.tsx` files.

An entry whose every glob ends in `.page-script` plus `.ts`, `.mts`, or `.cts` may set these fifteen
rules below `error`: `preferEffectString`, `preferEffectArray`, `preferEffectRecord`,
`forLoopPushToForEach`, `globalFetch`, `globalTimers`, `globalDate`, `globalRandom`, `globalConsole`,
`globalJson`, `cryptoRandomUUID`, `newPromise`, `asyncFunction`, `abortControllerInEffect`, and
`strictEffectProvide`. The presets ship that entry too. One entry that mixes test and page-script globs
may lower nothing.

Every other weakening fails
`starship/tsconfig-effect-plugin`: another required rule, a plugin flag, a wider glob such as
`**/*.ts`, or a missing or empty `include`, which `effect-tsgo` applies to every file.

`effect-tsgo` resolves `include` from the directory of the tsconfig that declares it, not from the
tsconfig that extends it.

### lintBugs

Turns on the bug rules and type information (`starship lint --type-aware`). With
`typeAware: false`, the layer leaves out every rule that needs types and `starship lint` passes
`--no-type-aware`; a type-aware rule added through `Starship.oxlint` then needs `typeAware` on.

### lintStyle

Turns on the style rules, with no options.

### deadCode

Turns on the `deadcode` step over every tracked source file in a declared workspace, minus tests,
`.d.ts` files, and `ignore`:

| Rule | Reports |
| :--- | :--- |
| `starship/dead-file` | A file no chain of imports, re-exports, dynamic imports, or path references reaches from an entry. |
| `starship/misnamed-test-file` | An unreached test file without a canonical suffix: one named `*.e2e.*`, `*.e2e-spec.*`, or `*.e2e-test.*`, or one that imports a test runner. Rename it to `*.e2e.test.*`, `*.contract.test.*`, or `*.oracle.test.*`; do not delete it. |
| `starship/unused-export` | An export of a reached, non-public file that no reached module imports. |
| `starship/shared-single-consumer` | A function or other logic that a `shared` package exports and exactly one `domain`, `vendor`, `shared`, or `ui` package uses. Move it into that package. |

Entries are package `exports`, `main`, `module`, `types`, `browser`, `bin`, and `imports`
targets, files the root and workspace `scripts` name, `<workspace>/scripts/*`, `*.config.*` files
and `alchemy.run.ts`, TanStack Start and Router files, tests, `.d.ts` files, files a tool loads
by path, and the `entry` paths. Every export of a public package entry point, a config file, a path-loaded
file, or an `ignore` path counts as used. Add `entry` for Vite `index.html` script entrypoints,
`bunfig.toml` `[test] preload` files, or source entrypoints when `package.json` points only at an
untracked `dist/` build output.

The files a misnamed test imports count as reached, so the step never reports its helpers as dead.
The test runners are `bun:test`, `@playwright/test`, `@stacbuild/starship/testing`,
`@stacbuild/starship/oracle`, `vitest`, `node:test`, `@jest/globals`, and `@effect/vitest`. A
module that imports one and that only a misnamed test loads is a helper, not a misnamed test. An
`entry` or `ignore` path that names the test file turns its finding off.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `entry` | `[]` | More entry paths, such as a file a tool loads by name. |
| `ignore` | `[]` | Paths never reported, such as templates and fixtures. |
| `exports` | `true` | `false` reports dead files and misnamed test files only. |
| `types` | `true` | `false` leaves type-only exports out. |
| `packageExports` | `"internal"` for a package with `"private": true`, `"public"` for every other | `"internal"` reports the unused exports of the files that `exports`, `main`, `module`, `types`, and `browser` name. `"public"` counts them as used. A value you set applies to every package. |
| `allowSingleUiConsumer` | `[]` | Files, directories, or globs of `shared` packages that a single `ui` package may use, such as a browser security module that oracles own on purpose. A `domain`, `vendor`, or `shared` package that alone uses one of these files still fails. |

`starship/shared-single-consumer` never reports types, schemas, errors, service tags, constants,
`wire: true` packages, or code that the `shared` package itself uses. A `service` may be the only
consumer, because it extracts pure logic so that an oracle can own it. A `ui` may be the only
consumer when `Starship.thinShell({ checkUiBrowserPureModules: true })` bans pure modules in its
browser files, or when `allowSingleUiConsumer` lists the file. Set
`packageExports: "public"` when a private root package publishes its build output, as this repository
does.

A non-literal `import()` in a workspace's production code turns off dead-file and misnamed-test
findings there and prints a note. One in a misnamed test turns off only the dead-file findings. An
active sunset whose `waiveLint` names one of these rules for a path downgrades the finding to a
warning.

### testing

Turns on the test-integrity rules. In test files and `*.testkit.*` modules: no module mocks
(`starship/no-module-mock`), real timers, source reads, or inline lint disables, and the
anti-tautology rules: no spy or mock functions and no call-count matchers
(`starship/no-test-doubles`, resolved by import binding, so Effect's `Layer.mock` passes), no
snapshot matchers (`starship/no-snapshot-tests`), and no DOM renderers such as `react-dom/server`,
`@testing-library/*`, `jsdom`, or `happy-dom` (`starship/no-dom-render-tests`). In test files
also: no focused or skipped tests, and no test without an assertion. `testBlocks` adds the
repository's own test helpers to `it.effect`, `it.scoped`, and `it.live`, the blocks that count as
tests for `expect-expect`.

In every linted file, production code and configs included, `starship/no-vitest` rejects each import
of `vitest`, `@vitest/*`, `@effect/vitest`, and `@fast-check/vitest` and their subpaths: static,
dynamic, `require`, `export from`, and type imports. Tests run on `bun:test`,
`@stacbuild/starship/testing`, and `@stacbuild/starship/oracle`.

### prose

Turns on the `prose` step and `starship/no-prose-comments`. The step reads every text file git
lists, skipping binary files, symlinks, lockfiles, `.git`, `node_modules`, `.turbo`, `.output`,
`.wrangler`, `.next`, `dist`, `build`, `coverage`, `.agents/skills`, `.claude/skills`, and `.codex/skills`. It reports
each em-dash (`starship/no-em-dash`) in any of those files and the markdown prose rules in `.md`
and `.mdx` files.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `exclude` | `[]` | Paths added to the defaults, such as `changes/**`. The prose step skips them and `no-prose-comments` is off under them. |
| `comments` | `true` | `false` leaves `starship/no-prose-comments` out of lint. |

The em-dash lint rule `starship/no-em-dash` is retired. `starship check` reports a
`Starship.oxlint` rule or override, or a sunset `waiveLint` entry, that still names it
(`starship/retired-lint-rule`).

### database

Names the `platform` package that owns the one database connection and every schema slice.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `package` | required | The database package. |
| `schemaPrefix` | `"schema/"` | A slice owner imports only `<package>/<schemaPrefix><db>`; the subpath must exist in the package's `exports` (`starship/db-missing-export`). |
| `runtimeSubpath` | `"runtime"` | The connection subpath. Only `service` and `ui` packages, Effect `hosts`, tooling, and tests import it (`starship/db-runtime-subpath`). |
| `allowedSubpaths` | `[]` | Other subpaths every slice owner may import. |
| `banOrmInShells` | `[]` | ORM packages `service` and `ui` workspaces never import outside tests (`starship/db-no-orm-in-shells`). |

### effect

Turns on the `starship-effect/*` rules (including Effect-first stdlib, `effect/crypto` enforcement, `HttpClient` over raw `fetch` except in browser files of a `ui` package, `no-http-api-below-shell`, `no-error-in-success-channel`, and the [domain core rules](#domain-core)), disables `unicorn/prefer-top-level-await` (which false-positives on `Effect.catch`), automatically loads the Effect Oxlint plugin, and makes
[`starship typecheck`](cli.md#typecheck) run `effect-tsgo tsrs` instead of `bun check`, so Effect
diagnostics fail it. Install `@effect/tsgo` at the workspace root.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `hosts` | `[]` | Packages that may run Effects (`no-effect-run`), open database connections, and call raw `node:crypto`, `crypto.subtle`, or `fetch`; a `platform` host may also use ambient time and randomness. |
| `banVendorTransport` | `true` | `starship-effect/no-vendor-transport`: vendor clients depend on `HttpClient.HttpClient`. Set `false` to turn it off. |
| `deterministicKinds` | `["domain", "shared"]` | Kinds that may not import live layers or use ambient time and randomness. Every `vendor`, and every `platform` outside `hosts`, also bans ambient time and randomness. |

#### Domain core

The domain core is every production file of a `domain` package outside `src/repo/**`, `src/http/**`,
`src/index.*`, and `src/live.*`. Three rules keep it pure, and `starship-effect/compose-domain-layers`
keeps its wiring in the package. The three rules also read the wiring files of a `domain` package, with one
exception: `starship-effect/domain-core-imports` skips `src/live.*`, which may import a runtime Layer such as
`Mac.layerWebCrypto` from `effect/crypto`.

| Files of a `domain` package | `domain-core-imports` | `immutable-domain-signatures` | `no-domain-mutable-state` |
| :--- | :--- | :--- | :--- |
| Domain core | checked | checked | checked |
| `src/index.*` | checked | checked | checked |
| `src/live.*` | exempt | checked | checked |
| `src/repo/**`, `src/http/**`, and `*.config.*` at the package root | exempt | exempt | exempt |

The same three rules read every production file of a `shared` package, `src/index.*` and `src/live.*`
included, because the domain core imports it. Its `*.config.*` files at the package root are exempt. So are
tests and testkits in both kinds. None of the rules takes an option.

| Rule | Reports |
| :--- | :--- |
| `starship-effect/domain-core-imports` | An import, for a value or a type, of a Node builtin, a third-party package, or an Effect module that is not pure, such as `Config`, `Stream`, `Cache`, `Ref`, or `Schedule`. Also a combinator that waits, retries, repeats, caches, or forks, such as `Effect.retry`; one that bridges a Promise: `Effect.promise`, `Effect.tryPromise`, `Effect.callback*`, and `Effect.async*`; `new Promise` and `Promise.*`; and reads of `crypto.subtle`, `process.env`, and `process.argv`. |
| `starship-effect/no-domain-mutable-state` | State that outlives a call: module-scope `let` and `var`, module-scope `Map` and `Set` instances, and closures or class methods that change what they captured. A `const` typed `ReadonlyMap` or `ReadonlySet` that nothing changes passes. |
| `starship-effect/immutable-domain-signatures` | `Map`, `Set`, `WeakMap`, `WeakSet`, `Array<T>`, and `T[]` in parameters, return types, exported types, and `Context.Service` shapes, at any depth. `Promise` and `PromiseLike` in the same places: a signature speaks `Effect` or a synchronous value. Also a write to a property of a parameter. |
| `starship-effect/compose-domain-layers` | A `src/index.*` that exports three or more `*Live` Layers of `src/repo/**` one by one. Compose them in `src/live.ts` and export that Layer. |

A `shared` package may import `HttpApi`, `HttpApiGroup`, `HttpApiEndpoint`, `HttpApiError`,
`HttpApiSchema`, `HttpApiMiddleware`, and `HttpApiSecurity` from `effect/http-api` or
`effect/unstable/httpapi` when it declares `wire: true`, or while no package declares it.
`starship-effect/no-http-api-below-shell` draws the same line.

An imperative SDK client that returns a `Promise` belongs in `src/http/` or `src/repo/` of a `domain`
package, or in a `vendor` or `platform` package. Call it there with `Effect.tryPromise`.
When a `src/http/` file calls neither `fetch` nor `HttpClient` itself, list the SDK in
[`Starship.ioWalls({ httpPackages })`](#iowalls), or `starship/adapter-io` reports the file as pure code.

`src/live.ts` and `src/index.ts` of a `domain` or `vendor` package are its wiring files. They may import
live Layers from `./repo/`, `./http/`, and `./live.ts`; `starship-effect/no-service-constructor-imports`
and [`starship/adapter-imports`](#iowalls) fail every other file of the core that does.

### ambientEnv

Turns on `starship/no-ambient-env`: no `process.env`, `Bun.env`, `Deno.env`, or
`import.meta.env` reads, and no `env` import from `node:process`, `bun`, or `cloudflare:workers`,
outside the workspaces `allow` selects, the repo-relative file paths or
globs `allowPaths` lists, and tests. Use `allowPaths` for narrow single-file exceptions such as a
shipped standalone script instead of allowing a whole workspace. `envModules` adds modules whose
named imports count as ambient reads, such as `{ source: "$env/dynamic/private", imports: ["env"] }`.

### oracle

Turns on the `oracle/*` rules and automatically loads the oracle Oxlint plugin.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `testHarnesses` | `["@effect/vitest"]` | Packages whose `it` and `test` register tests, for `oracle/no-unit-test` and `oracle/require-oracle-tests`. Their own production files may hold test code. `@stacbuild/starship/testing` always counts, so name only your own packages. |
| `contractBoundaries` | `[]` | Module patterns that count as a real boundary for `starship/contract-boundary`, such as a Postgres test harness (`@acme/testing/postgres`). `starship/oracle-purity` keeps the same modules out of oracle files. `@stacbuild/starship/testing/postgres` always counts. |
| `allowEmbeddedSqlite` | `[]` | Packages whose oracles may open embedded SQLite, for lint and for `starship oracle`. List only a package whose product is a client-side SQLite store. See [Oracles without a database](#oracles-without-a-database). |
| `strict` | `[]` | Rules that make `starship oracle` fail the `platform` and `tooling` packages they select on code no oracle owns. `exclude` holds thin I/O adapter paths whose unowned mutants do not fail the run. `shared`, `domain`, and `vendor` packages are strict by kind; see [Strict ownership](#strict-ownership). |
| `lock` | `{}` | `starship check` compares every law with the lock file (default `oracles.lock`), and passes without the file while no law exists. `exclude` takes package-name globs whose laws stay out of the lock. Set `false` to turn the lock off. |
| `maxStatementChars` | `1600` | `oracle/law-concise`: each `law.statement` has at most this many characters. Set `false` to turn it off. |
| `banFakeAttribution` | `true` | `oracle/no-fake-attribution`: no approval stamp such as `Decision by <name> (GitHub <login>)` in `law.authority`. Set `false` to turn it off. |
| `maxWords` | `20` | Words per sentence or bullet that `oracle/law-readability` allows. |
| `allowTerms` | `[]` | Public protocol or product names, such as `rUSD`, that `oracle/law-readability` accepts besides its built-in list. |
| `features` | `false` | `oracle/law-feature`: each law names a feature of the package's `GLOSSARY.md`. See [Law features](#law-features). |

Five more rules on laws are errors whenever `Starship.oracle()` is in `packs`:

- `oracle/law-readability`: each sentence or bullet of a `law.statement` has at most 20 words,
  uses the active voice, and holds no semicolon, "For every" preamble, code formula, or internal
  camelCase name. The pack options `maxWords` and `allowTerms` tune the limits.
- `oracle/no-declaration-only-law`: a law fails when the code it owns holds no function, no regular
  expression, no schema check or filter, and no `HttpApiSchema` annotation. In a law that also owns
  logic, each `owns` entry that holds only declarations fails. A constant that only combines
  constants of other files of the repository is a declaration too. So is an Effect `Config` built from
  constructors and `withDefault`, `option`, `nested`, `all`, or `schema`. `Config.map`,
  `Config.mapOrFail`, and `Config.orElse` run a function, so they are logic. Strict ownership asks no
  owner for a declaration.
- `oracle/no-readme-authority`: `law.authority` never cites a `README.md` of the repository. A URL
  and a file under `node_modules` pass.
- `oracle/no-redundant-callee-law`: a law fails when the code another law of the package owns
  already reaches every function its `owns` names, across relative imports. A law that owns a
  whole file is exempt, so a module several workflows share can keep one law.
- `oracle/no-sibling-law-sprawl`: laws one readable law could hold fail. Laws of different
  features are never compared:
  - laws of one file with the same `owns` list and driver, when there are more than 3 or the two
    shortest statements total at most 1550 characters;
  - a law whose owned files or functions other laws of the package already own, when the two
    statements total at most 1550 characters and its files total at most 200 non-blank lines. Two laws
    that own exactly the same code fail at any file size;
  - two laws that own code of one same file only, even different functions of it, when the file has
    at most 200 non-blank lines and the two statements total at most 1550 characters;
  - laws that each own only the same `src/file.ts#symbol`, when there are more than 3, at any file
    size and statement length;
  - laws whose owned files total at most 70 non-blank lines each, from the third on. A `shared`
    package counts only laws that name the same feature. A single-package repository counts them per
    `src/<module>/` directory.

  The 1550-character limit is 50 less than `maxStatementChars` (1600 by default) and moves with it.
  With `maxStatementChars: false` it stays 1550.

#### Law features

`Starship.oracle({ features: true })` turns on `oracle/law-feature`, which groups the laws of a
package by the features its `GLOSSARY.md` lists. It is off by default. Each `###` heading in the
`## Features` section names one feature, and the paragraph below it is a one-sentence summary:

```md
## Features

### Bio verification

A member proves that they own a social account by adding a code to its bio.
```

The slug of a feature is its heading in lowercase kebab-case, here `bio-verification`. Accents and
quotation marks drop out, so `Buyer's café` gives `buyers-cafe`. A slug starts with a letter, and no
two headings of one file share one. A law names the slug in `law.feature`:

```ts
oracleProperty({
  id: "bio-verification.check-and-expire",
  law: { feature: "bio-verification", statement, authority, limits },
  // ...
});
```

| Check | What passes |
| :--- | :--- |
| `law.feature` | Static text in the oracle file that equals one of the slugs. The finding for any other value lists them. |
| `id` | `<feature>.<slug>`: the law's own feature, a dot, and a lowercase kebab-case slug. `check-and-expire`, `other-feature.check-and-expire`, and `bio-verification.` fail. |
| File name | `<feature>.oracle.test.ts` or `<feature>.<part>.oracle.test.ts`, such as `bio-verification.expiry.oracle.test.ts`. Every law in the file has that feature. |
| `GLOSSARY.md` | A `## Features` section with at least one feature, and a law for each feature. The finding for a feature without a law is on the package's first oracle file. |

A package that holds laws for the features of another one names it in `featuresFrom`. Its laws then
use that package's features, and count as laws for them:

```ts
packages: {
  "@acme/accounts": { kind: "domain" },
  "@acme/social-ids": { kind: "shared", featuresFrom: "@acme/accounts" },
},
```

`starship/glossary-redefinition` reads no term from `## Features`, so a feature may have the name of a
term that the root `GLOSSARY.md` defines.

#### Test kinds

`oracle/require-oracle-tests` is an error whenever `Starship.oracle()` is in `packs`, and takes no
options of its own: Starship passes it the workspace table (with each `ui.serverPaths`), the
`Starship.e2e` workspaces, `testHarnesses`, and `checkUiBrowserPureModules` of
[thinShell](#thinshell). Every test file names its kind in the segment
before `.test.<ext>`:

| File | Kind | Run by |
| :--- | :--- | :--- |
| `<name>.oracle.test.<ext>` | oracle: laws over pure behavior | `starship oracle` |
| `<name>.contract.test.<ext>` | contract: our code against a real boundary, or the presentation code in the browser files of a `ui` | the host's test command |
| `<name>.e2e.test.<ext>` | E2E: a running stack, driven from outside | the host's E2E runner |
| `<name>.testkit.<ext>` | test support: fixtures, models, drivers, fakes | nothing; `bun test` skips it |

Any other test file (`*.test.ts`, `*.spec.ts`, `*_test.ts`) fails as a generic name. The rule then
checks each kind's place:

| Workspace | `*.oracle.test.*` | `*.contract.test.*` | `*.e2e.test.*` |
| :--- | :--- | :--- | :--- |
| `shared` | anywhere | never, except under `src/schemas/**` with `schemas: true` | never |
| `domain`, `vendor` | anywhere | only under `src/repo/**` and `src/http/**`, in a `domain` under `src/reads/**` with `reads: true`, and in a `vendor` under `src/parsers/**` with `parsers: true` and `src/drivers/**` with `drivers: true` | never |
| `service` | never | anywhere | never |
| `ui` | never | anywhere; only under `ui.serverPaths` with `checkUiBrowserPureModules: true` | never |
| `platform`, `tooling` | anywhere | anywhere | never |
| an E2E workspace `Starship.e2e` lists | never | never | anywhere |

It also fails a testkit that registers a test, and a production file outside `tooling` and the
`testHarnesses` packages that imports a test runner (`bun:test`, `vitest`, `node:test`,
`@jest/globals`, `@fast-check/vitest`) or registers a `test`, `it`, or `describe`. Two companion
rules run in every config: `starship/no-test-imports` fails a production file outside `tooling`
that imports a test file or a testkit, and `starship/contract-boundary` fails a contract file in a
`service`, `ui`, `domain`, `vendor`, or `shared` workspace that value-imports no boundary module, directly
or through one testkit it imports. Both rules follow relative paths, the `paths` aliases of the
workspace's `tsconfig.json` (inherited through `extends` too), `#` subpath imports, and the
`exports` of workspace packages. `platform` and `tooling` workspaces are exempt: their boundary is
an SDK, a host runtime, or the toolchain. The boundary modules are the database and HTTP sets of
[ioWalls](#iowalls), `node:fs`, `node:net`, `node:child_process`, `node:http`, `node:https`, Bun
I/O (`Bun.spawn`, `Bun.file`, `Bun.write`, `Bun.serve`, `Bun.$`), `cloudflare:test`, `miniflare`,
`wrangler`, `@alchemy.run/*`, and `contractBoundaries`.

In the browser files of a `ui`, everything outside `ui.serverPaths`, `starship/contract-boundary`
asks for something else, since presentation formatting, copy, and visual tokens stay there. Directly
or through one testkit, the contract test:

- imports a production file of its own workspace, so an empty test or a test of another package
  fails;
- loads no production file under `ui.serverPaths`, so a test of server code moves there and reaches a
  real boundary;
- reaches no database.

With `Starship.thinShell({ checkUiBrowserPureModules: true })`, `ui` contract tests go only under
`ui.serverPaths`, each one reaches a real boundary, and a `ui` without `serverPaths` holds no tests.

Stage a migration with a sunset entry whose `waiveLint` lists `oracle/require-oracle-tests` for the
files still waiting to be renamed or ported.

#### Oracles without a database

`starship/oracle-purity` runs in every config. It fails an `*.oracle.test.*` file when a module it
value-imports, at any depth through testkits, production modules, and workspace packages:

- imports a database engine, client, or driver, such as `pg`, `postgres`, `@electric-sql/pglite`,
  `@effect/sql-pg`, or `ioredis`, or uses `Bun.SQL`, `Bun.sql`, `Bun.postgres`, `Bun.redis`, or
  `Bun.RedisClient`;
- imports a `contractBoundaries` module;
- imports embedded SQLite, such as `bun:sqlite` or `node:sqlite`, in a package that
  `allowEmbeddedSqlite` does not list.

The finding names the path of imports that leads there. An oracle file and its testkits also import
no ORM (`drizzle-orm`, `kysely`); a production module they reach may, for example to declare tables.
In a `domain` or `vendor` package, an `owns` entry never names `src/repo/**` or `src/http/**`, nor
`src/reads/**`, `src/parsers/**`, or `src/drivers/**` of a package that turns them on. In a `shared`
package with `schemas: true`, it never names `src/schemas/**`.

`starship oracle` refuses the same calls while an oracle runs
([The Bun engine](cli.md#the-bun-engine)), so a computed import does not get past the rule.

```ts
Starship.oracle({
  contractBoundaries: ["@acme/testing/postgres"],
  allowEmbeddedSqlite: ["@acme/device"],
}),
```

#### Strict ownership

`starship oracle` fails a strict package on any mutant in code no oracle owns. Which packages are
strict follows from their kind:

| Kind | Strict | Left out of ownership |
| :--- | :--- | :--- |
| `shared` | always | `src/schemas/**` of a package with `schemas: true` |
| `domain`, `vendor` | always | each production file under `src/repo/**` or `src/http/**` that passes Lock B1 and Lock B2 ([ioWalls](#iowalls)), each [page script](#page-scripts) under `src/http/**`, `src/reads/**` of a `domain` that turns it on, and `src/parsers/**` or `src/drivers/**` of a `vendor` that turns them on |
| `platform`, `tooling` | when a `strict` rule selects it, which a package with oracle files needs | the selecting rules' `exclude` paths |
| `service`, `ui` | never by config | these kinds hold no oracle tests |

`starship oracle` evaluates Lock B1 and Lock B2 on every run with the predicate the lint rules use
(`evaluateAdapterLocks`), so a stowaway or an over-cap adapter is owned even when lint is skipped.
`Starship.define` rejects a `strict` rule whose `kind` lists a kind other than `platform` or
`tooling`, or whose `packages` names a package declared by name in `workspaces.packages` with such a
kind. A `shared`, `domain`, or `vendor` package that only a `workspaces.globs` entry declares passes
`Starship.define` and is still strict by kind at run time. Stage a temporary exclusion for those
three kinds with a sunset
`waiveOwnership` entry (see [sunsets](#sunsets-papercuts-and-context)), never with `exclude`. A
`waiveOwnership` path may be a glob that spans workspaces, such as `packages/*/src/legacy/**`; each
strict package leaves out its production files that the glob matches. `--strict-ownership` makes
every checked package strict.

A `platform` or `tooling` package that holds an `*.oracle.test.*` file needs a `strict` rule that
selects it. Without one, `starship check` fails with `starship/unstrict-oracles`. Until oracles own
the rest of such a package, a `waiveOwnership` entry that covers all its production files under
`src/` stands in for the rule.

The `ownership` step of `starship check`, also with `--fast`, fails on the same code without a test
run: see [Ownership only](cli.md#ownership-only).

A strict package with no `*.oracle.test.ts` file fails when it still has a production file under
`src/` outside its exclusions, and is skipped when every production file is excluded.

### ioWalls

The I/O walls run in every config, for production files of `domain`, `vendor`, and `shared`
workspaces, and `starship/no-db-reexport` for all but `tooling`; `Starship.ioWalls(...)` only tunes
them.

| Rule | Lock | Reports |
| :--- | :--- | :--- |
| `starship/io-imports` | A | In a `domain` or `vendor` package, a value import of the database set outside `src/repo/**`, or a value import of the HTTP set or a use of the global `fetch`, `XMLHttpRequest`, or `WebSocket` outside `src/http/**`. In a `shared` package, any database, HTTP, file system, network, process, `bun`, or `cloudflare:*` import, or a `Bun` I/O member. A global counts directly, through `globalThis`, `window`, `self`, or `global`, and when destructured, as in `const { fetch } = globalThis`; a parameter or local binding of the same name in scope passes. |
| `starship/no-db-reexport` | A | In every workspace except `tooling`, an export that passes on a value of the database set: `export * from "drizzle-orm"`, `export { eq } from "drizzle-orm"`, or an import that the file exports again, also under a new name. A re-export of the `Starship.database` package passes, and so do `export type` and `type` names. |
| `starship/adapter-imports` | Core to adapters | In a `domain` or `vendor` package, an import of `src/repo/**`, `src/http/**`, or turned-on `src/drivers/**` of the same package from any production file or `*.oracle.test.*` file outside those directories, directly or through the package's own `src/index.ts` or `src/live.ts` when an adapter is behind that file. Types count: `import type`, `export type`, `import("./repo/orders.ts").Row`, and `typeof import("./repo/orders.ts")` fail too, so declare a shared type in the core. `src/index.ts` and `src/live.ts` themselves, contract tests, and testkits pass. |
| `starship/adapter-io` | B1 | In a `domain` or `vendor` package, a file under `src/repo/**` that reaches no database module, or one under `src/http/**` that reaches no HTTP module or global and imports no other `vendor` workspace. |
| `starship/adapter-branches` | B2 | In a `domain` or `vendor` package, a function under `src/repo/**` or `src/http/**` over `maxBranches` branch points, or a file there over `maxFileBranches` in total. `if`, `?:`, a `case` with a test, loops, `&&`, and `\|\|` each count, and a nested function counts on its own. |

`import type` and `export type` carry no I/O and pass every rule here but `starship/adapter-imports`; a re-export counts as an import.
`starship/io-imports`, `starship/adapter-io`, and `starship/adapter-branches` skip
[page scripts](#page-scripts). `src/drivers/**` of a `vendor` with `drivers: true` follows
[its own table](#vendor-drivers), and `src/reads/**` of a `domain` with `reads: true` follows
[another](#domain-reads).

The core declares each port, the adapter implements it, `src/live.ts` composes the live Layers, and
`src/index.ts` exports the port and the composed Layer:

```ts
// src/ports.ts
export class Orders extends Context.Service<
  Orders,
  { readonly find: (id: string) => Effect.Effect<Order, OrderMissing> }
>()("acme/Orders") {}

// src/repo/orders.ts
export const ordersLive = Layer.effect(Orders, makeOrders);

// src/live.ts
export const OrdersLive = Layer.mergeAll(ordersLive, receiptsLive);

// src/index.ts
export { Orders } from "./ports.ts";
export { OrdersLive } from "./live.ts";
```

A package with one adapter needs no `src/live.ts`: `src/index.ts` re-exports `ordersLive` from
`./repo/orders.ts`.

An oracle provides `Layer.succeed(Orders, ...)` with its state in memory, and
`src/repo/orders.contract.test.ts` runs `ordersLive` against a real database.

- **Database set:** the `Starship.database` package and its subpaths, `banOrmInShells` entries,
  `drizzle-orm`, `@effect/sql`, `@effect/sql-*`, `effect/sql`, `effect/unstable/sql`, `pg`,
  `postgres`, `kysely`, `@prisma/client`, `@neondatabase/serverless`, `@planetscale/database`,
  PGlite, the MySQL, SQL Server, MongoDB, Redis, DuckDB, and libSQL clients, the SQLite modules
  (`bun:sqlite`, `node:sqlite`, `better-sqlite3`, and the native `expo-sqlite`,
  `react-native-sqlite-storage`, `react-native-quick-sqlite`, `react-native-nitro-sqlite`,
  `@op-engineering/op-sqlite`, and `nitro-sqlite`), and the globals `Bun.SQL`, `Bun.sql`,
  `Bun.postgres`, `Bun.redis`, and `Bun.RedisClient`.
- **Packages that re-export the database set:** Starship adds a workspace package to the database set
  when one of its `exports` (or `main`, or `src/index`) passes on a value of that set, also through
  relative files and other workspace packages. This needs no option and ignores waivers: while a
  `waiveLint` entry covers `starship/no-db-reexport` on `@acme/db`, `starship/io-imports` still
  reports each consumer of `@acme/db` outside `src/repo/**`. The whole package counts, so an import of
  its client is reported too. `starship/adapter-io`, `starship/contract-boundary`,
  `starship/no-pure-modules-in-shell`, `starship/file-size`, and strict ownership use the same set;
  `starship/db-no-orm-in-shells` does not, so a service may still import the package to wire its
  Layer. Starship reads only packages whose `package.json`, or the root one, lists a database package,
  `effect`, or a package already found. A re-export of `bun:sqlite`, `node:sqlite`, or `SQL` from `bun`
  in any other package gets the `starship/no-db-reexport` finding but does not join the set.
- **HTTP set:** `effect/http`, `effect/unstable/http`, the HTTP modules of `@effect/platform*`,
  `undici`, `node-fetch`, `axios`, `ky`, `got`, `ofetch`, `expo/fetch`, `nitro-networking`,
  `node:http`, `node:https`,
  `node:http2`, `node:dns`, `node:dns/promises`, `httpPackages`, and the `HttpApiClient` module of `effect/http-api`,
  `effect/unstable/httpapi`, and `@effect/platform*` (as a subpath or a named import). The other
  HTTP API declarations (`HttpApi`, `HttpApiGroup`, `HttpApiEndpoint`, `HttpApiError`,
  `HttpApiSchema`) are not transport, so a `shared` wire package may import them.
- **Native set**, banned in `shared` packages: `react-native-*`, `@react-native-*/*`,
  `@react-navigation/*`, `expo`, `expo-*`, `@expo/*`, `nitro-ui-*`, and similar packages.
  `starship/external-imports` bans the frameworks `react-native`, `expo-router`, and
  `@effect/atom-react` there.
- **Browser state**, banned in `shared` packages: `document`, `window`, `navigator`, `location`,
  `history`, `localStorage`, `sessionStorage`, `indexedDB`, `caches`, and `cookieStore`. A `typeof`
  check passes.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `httpPackages` | `[]` | Module patterns added to the HTTP set, such as the repository's own HTTP client package or a third-party SDK that `src/http/**` wraps. A subpath such as `@acme/browser/driver/read` adds that module and the subpaths below it, so `@acme/browser/contracts` stays free of I/O. A type-only import of an entry satisfies `starship/driver-io` and carries no I/O for the other rules. |
| `adapters.maxBranches` | `6` | Branch points per adapter function. |
| `adapters.maxFileBranches` | `12` | Branch points per adapter file, summed over its functions and its top level. |

```ts
Starship.ioWalls({
  httpPackages: ["@acme/http", "@acme/browser/driver/read"],
  adapters: { maxBranches: 6, maxFileBranches: 12 },
}),
```

### e2e

Declares the workspaces that hold E2E tests built with `e2e` (`@e2e-dev/web`). `Starship.define`
requires each one to be declared by name in `workspaces.packages` with kind `"tooling"`; a
`workspaces.globs` entry does not count. Every test file in it is a `*.e2e.test.*` file (set
`tests: ["tests/**/*.e2e.test.ts"]` in `e2e.config.ts`). Repositories with a `service` or `ui`
workspace that cannot run E2E tests yet opt out explicitly with
`Starship.e2e({ disabled: true, why: "..." })`.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `workspaces` | required | The E2E workspaces, by package name. |
| `allowImports` | `[]` | Module patterns an E2E file may import from the database package, for seeding fixtures, such as `@acme/db/schema/*`. |
| `coverage` | off | `false`, or the targets the `e2e` check step requires an E2E file, testkit, or imported helper to reach. |
| `disabled`, `why` | none | Explicit opt-out instead of `workspaces`, explaining why the repository has no E2E suite. |

Lint runs these rules on every file of an E2E workspace, with `starship/no-real-timers-in-tests`
off:

| Rule | Reports |
| :--- | :--- |
| `starship/e2e-no-retries` | A `retries`, `retry`, or `repeats` property whose value is not the literal `0`, or `repeatEach` not `1`, in `e2e.config.ts` or any other file in the E2E workspace. |
| `starship/e2e-no-blind-sleeps` | `Bun.sleep`, `Bun.sleepSync`, `Effect.sleep`, `Effect.delay`, `timers/promises`, `*.waitForTimeout()`, and `new Promise((r) => setTimeout(r, n))`. `expect.poll`, `locator.waitFor()`, and `AbortSignal.timeout` pass. |
| `starship/e2e-no-internal-imports` | An import of a `domain`, `vendor`, `service`, or `ui` workspace, of the database package outside `allowImports`, or a relative import that leaves the E2E workspace. |
| `starship/e2e-no-playwright` | An import of `@playwright/test` or `playwright`; standardize E2E workspaces on `e2e` (`@e2e-dev/web`). |

`starship/no-module-mock`, `no-test-doubles`, `no-snapshot-tests`, and `no-dom-render-tests` stay
on there too.

The `e2e` step of `starship check` runs whenever `Starship.e2e()` is in `packs`, `--fast`
included. It reports a `--retries`, `--retry`, `--rerun-each`, or `--repeat-each` flag with a
value other than `0` (or `1` for `--repeat-each`) in an E2E workspace's `package.json` scripts
(`starship/e2e-no-retries`). With a `coverage` object it fails if a configured `api`, `routes`, or
`unions` target discovers zero targets, and fails on every target no scanned file reaches
(`starship/e2e-uncovered`). The scanned files are the `*.e2e.test.*` files and testkits of the E2E
workspaces, and every module of those workspaces that they import, except `*.config.*` files. A
helper such as `tooling/e2e/src/client.ts` counts without a `*.testkit.ts` name:

| Field | Targets | Target id |
| :--- | :--- | :--- |
| `api` | Every `HttpApiEndpoint` of each `HttpApiGroup.make("<group>")` in the package (resolving import aliases and tracking each group chain separately) | `<group>.<endpoint>` |
| `routes` | Every `createFileRoute("<path>")` under `dir` (default `src/routes`) in the package | the route path |
| `unions` | The tags of the `Schema.TaggedStruct` members of the named module-level export (resolving `Schema` aliases), such as a queue job union; opt-in, since a browser cannot reach them | `<export>:<tag>` |

An API target counts as reached when a scanned file holds one of these:

- A typed client call chain ending in `<group>.<endpoint>`, or, for a group made with
  `{ topLevel: true }`, any call ending in `.<endpoint>(...)`, such as `client.health()`.
- A request with the endpoint's HTTP method and a path that matches it. `GET /api/items/:id` does not
  cover `DELETE /api/items/:id`.

These calls are requests:

| Call | Method |
| :--- | :--- |
| `request.post(path)`, `api.del(path)`, and any other call named after a method | the name |
| `fetch(path, options)`, `new Request(path, options)`, `request`, `axios`, `ky`, `ofetch`, and `$fetch` | `options.method`, or `GET` without one |
| `page.goto(path)`, `app.open(path)`, `visit`, `navigate`, and `new EventSource(path)` | `GET` |
| Any call with an upper-case method argument, such as `loft.answered("DELETE", path)` | that argument |
| An object with `method` and `url`, `path`, `pathname`, or `href` | its `method` |
| `route(path)`, `waitForRequest(path)`, and `waitForResponse(path)` | unknown, or the one method that a predicate names |
| A call of a function in a scanned file that passes its parameter to a request | the method of that request |

A request whose method is unknown, such as `fetch(path, init)` with a computed `init`, covers an
endpoint only when no endpoint with another method matches the path. A string that no request uses,
such as `expect(link).toBe("/api/items/1")`, covers no API target. The step follows `const` strings,
object members, `for...of` lists, and functions that return a path, but not a `let` or a value
computed at run time. A helper outside the E2E workspace needs the method as an argument.

A route target counts as reached when any string in a scanned file matches its path; a union tag, when
a string equals it. In a path, `:param` and `$param` match one segment, the query string is ignored,
and so is a leading origin, `**`, or dynamic value: `**/api/items/*`, `${base}/api/items/${id}`, and
`base + "/api/items/" + id` all match `/api/items/:id`.

`exempt` lists target ids left out on purpose, each with its `why`; an entry whose target is gone or
already covered fails as `starship/e2e-stale-exempt`. Without `coverage`, or with `coverage: false`,
the step skips the targets.

The step reads files and never runs a browser, so a pass prints
`80/80 target(s) declared, not run (0 exempt)`. It also warns with `starship/e2e-not-in-ci`, without
failing, when the repository has CI workflow files (`.github/workflows/`, `.source/workflows/`, or
`.depot/workflows/`) and none of their steps runs the E2E tests. A step counts when it calls `e2e run`,
a test script of the E2E workspace, or a root `package.json` script that reaches one.

```ts
Starship.e2e({
  workspaces: ["@acme/e2e"],
  allowImports: ["@acme/db/schema/*"],
  coverage: {
    api: { package: "@acme/wire" },
    routes: { package: "@acme/web" },
    exempt: [{ target: "admin.resetDemo", why: "Runs only in the demo stack." }],
  },
}),
```

### thinShell

Keeps `service` and `ui` workspaces thin, since no oracle owns code there. `Starship.thinShell()`
works without options and turns on four rules, for production files only (test files and testkits are
exempt):

| Rule | Reports |
| :--- | :--- |
| `starship/thin-shell` | A function over its cognitive complexity cap, with each increment by line. |
| `starship/no-pure-modules-in-shell` | A module that exports functions but reaches nothing a shell is for. |
| `max-depth` (Oxlint) | Blocks nested deeper than `maxDepth`. |
| `starship/max-lines-per-function` | A function over its line cap, without blank and comment lines. A function called where it is written is not checked. |

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `serviceMaxComplexity` | `8` | Cognitive complexity per function in a `service`. |
| `uiMaxComplexity` | `8` | Cognitive complexity per function in a `ui`. |
| `maxDepth` | `2` | Nested blocks per function. |
| `maxLinesPerFunction` | `60` | Lines per function that returns no JSX. |
| `maxLinesPerJsxFunction` | `100` | Lines per function that returns JSX, such as a component. |
| `budgets` | none | `{ maxComplexity, paths }` entries with repository-relative paths. The last budget that matches a file replaces its kind's cap, and a budget may name paths of other kinds. |
| `checkUiBrowserPureModules` | `false` | Set `true` to check every non-JSX file of a `ui` workspace with `no-pure-modules-in-shell`. By default the rule checks only `ui.serverPaths` there, and browser files keep their presentation formatting, copy, and visual tokens, which contract tests check there. `true` also keeps `ui` contract tests under `ui.serverPaths`, where each one reaches a real boundary (see [Test kinds](#test-kinds)). |
| `browserPackages` | `[]` | Extra browser, WebGL, WASM, DOM, or native adapter package patterns that count as shell modules in `ui` workspaces. React Native, Expo, and Nitro UI packages count without an entry. |

**Fix a finding in the same file first.** Return early, or split a private helper: a nested or
separate function scores on its own. That is the whole fix for a boot entrypoint, CLI flags, or the
labels of one component. Move what remains by concern: a business rule to `domain`; observability
scrubbing, HTTP rate limits, retries, polling, or token signing to `platform`; a rule two or more
workspaces use, or that browser code needs, to `shared`.

**Cognitive complexity** follows SonarSource. `if`, `switch` (once, not per `case`), each loop,
`catch`, and `?:` add 1 plus their nesting depth, and nest their body. `else if`, `else`, each run of
one operator in an `&&` and `||` chain, and a labeled `break` or `continue` add 1. `??` adds nothing.
Two points differ from SonarSource: a nested function scores on its own, with its nesting reset to 0
and nothing added to the function around it, and recursion adds no increment. The code of a file
outside every function, class field initializers included, scores as one unit against the same cap.

**JSX.** A function returns JSX when any `return` or arrow body gives an element or a fragment:
directly, in one side of `?:`, `&&`, or `||`, in an array or a `.map()`, through `createPortal`, or
through a local variable or function that holds one. Its file extension does not matter, and a
nested handler counts against its own cap.

**Host limits.** `max-depth` and `starship/max-lines-per-function` apply to the production files of
`service` and `ui` workspaces only. Their tests, testkits, and nested workspaces of another kind
keep the `max-depth` and `max-lines-per-function` values `Starship.oxlint({ rules })` sets. An
override or a sunset waiver that names Oxlint's `max-lines-per-function` replaces the Starship rule
in its files.

**Pure modules.** The rule checks every `.ts`, `.mts`, `.cts`, `.js`, `.mjs`, and `.cjs` file of a
`service` workspace and of the `ui.serverPaths` of a `ui` workspace, or every such file of the `ui`
with `checkUiBrowserPureModules: true`. A function counts as exported directly, inside an object literal (`export const policy = { decide: (x) => ... }`), or wrapped by a call
(`export const f = memo((x) => ...)`). A file passes when it exports only types, constants, schemas,
classes, or re-exports. It also passes when it, or a module of the same workspace it value-imports by
relative path, by its own package name, by a `tsconfig.json` `paths` alias, or by a `#` subpath import,
has a shell signal:

- a value import of `node:*` or a bare Node builtin such as `crypto`, `bun:*`, `cloudflare:*`,
  a UI or browser adapter library (`react`, `react-dom`, `@tanstack/*`, `three`, `lowlight`,
  `@effect/wa-sqlite`, etc.), a ui library workspace, a native module (`react-native`, `expo-*`, `react-native-*`, etc.), a package matching `browserPackages`, a `.wasm`/media/style asset
  import, an `effect/http*` or `effect/ui` module, or a module of the database or HTTP set of
  [ioWalls](#iowalls);
- a value import of `Effect`, `Layer`, `Context`, `ManagedRuntime`, `Config`, `Logger`, `Metric`,
  `Tracer`, `Clock`, `Random`, `Stream`, `Queue`, `PubSub`, `Deferred`, `Fiber`, `Ref`,
  `SynchronizedRef`, `Scope`, `HttpApiBuilder`, `HttpRouter`, `HttpClient`, or `HttpServer*` from
  `effect` or as an `effect/<Name>` module. `Option`, `Result`, `Schema`, `DateTime`, `Match`, and the
  other data modules stay pure;
- a value import of a workspace declared `platform`, such as the package that wraps the Worker runtime;
- value imports of two or more `domain` or `vendor` workspaces, since only a `service` may compose them;
- a runtime global, such as `fetch`, `process`, `document`, `setTimeout`, `WebAssembly`, or
  `Response`, or `import.meta.env` (ambient `crypto` alone does not mark a module as shell code);
- JSX, a `yield*`, an `async` function, an `await`, a class that extends `DurableObject` or
  `WorkerEntrypoint`, or a default-exported Worker handler (`fetch`, `queue`, `scheduled`, or `alarm`).

```ts
Starship.thinShell({
  budgets: [{ maxComplexity: 12, paths: ["apps/api/src/handlers/legacy/**"] }],
}),
```

The adapter directories of `domain` and `vendor` packages need no budget: Lock B2
(`starship/adapter-branches`, see [ioWalls](#iowalls)) caps them by default.

### fileSize

Turns on `starship/file-size`: each file other than a test file or testkit stays within its budget
of lines of code. Blank and comment-only lines do not count. `Starship.fileSize()` needs no option:

| Files | Lines |
| :--- | :--- |
| `src/**` of a `service` or `ui` workspace | 350 |
| `src/index.ts` and `src/index.tsx` of a `service` or `ui` workspace | 50 |
| `src/**` of every other workspace | 500 |

`budgets` adds `{ max, paths }` entries after these, with repository-relative paths. The last budget
whose paths match a file wins, so list a general budget first and its exceptions after it.

A finding names the seam it sees in the file: two or more `Context.Service` classes, database or
HTTP I/O mixed with pure logic (with the `src/repo/` or `src/http/` file to move the I/O into), or
groups of top-level declarations that never reference each other.

### sunsets, papercuts, and context

`starship check` runs a check only when its pack is in `packs`.

| Pack | `starship check` runs | Options |
| :--- | :--- | :--- |
| `sunsets` | Schema, orphaned paths, satisfied triggers, passed `expires` dates, and waiver paths in the ledger | `file`, default `sunsets.yaml` |
| `papercuts` | Schema and unique ids in the ledger; entries older than 30 days warn | `file`, default `papercuts.yaml` |
| `context` | Required context files, line caps, live links, template placeholders, a `GLOSSARY.md` and map row per `domain` and stateful `vendor`, [allowed Markdown files](#allowed-markdown-files), and redefined root terms. The prose rules belong to the `prose` step. | `agentsMaxLines` (150), `contextMapMaxLines` (100), `domainGlossaryMaxLines` (300), `allowMarkdown` (none) |

A sunset entry stages a temporary exception with a retirement trigger instead of a config change.
Beside `waiveDagEdges`, `waiveImports`, `waiveLint`, and `quarantine`, an entry may carry
`waiveOwnership: [{ path }]`: each path (a file, directory, or glob) of a strict package that
strict ownership leaves out while the entry exists. It is the only way to exclude code of a
`shared`, `domain`, or `vendor` package, which take no `exclude`. `starship oracle` reads the paths
through `sunsetOwnershipWaivers(root, file)` and adds them to the package's exclusions.
`starship check` fails a `waiveOwnership` path that matches no tracked file or falls outside the
entry's `paths`. Deleting the entry makes the code strict-owned again.

`waiveLint` covers every Oxlint rule and these check rules, whose finding it downgrades to a `!`
warning that names the sunset:

| Rule | Step | What the waiver covers |
| :--- | :--- | :--- |
| `starship/dead-file`, `starship/misnamed-test-file`, `starship/unused-export`, `starship/shared-single-consumer` | `deadcode` | Each finding for a file the path matches |
| `starship/tsconfig-effect-plugin` | `tsconfig` | Each finding for a tsconfig the path matches |
| `starship/allowed-markdown` | `context` | Each Markdown file the path matches |
| `starship/context` | `context` | The missing `GLOSSARY.md` and the missing `CONTEXT-MAP.md` row of a workspace whose directory or `GLOSSARY.md` the path matches |
| `starship/stale-oxlint-config` | `setup` | Each Oxlint config the path matches, without a warning |

A `path` that is a directory or a glob covers only the files that were there before you started. It never
covers [a file you just added](cli.md#new-files-under-a-waived-directory), which needs an entry with its
exact path. `oracle/require-oracle-tests` takes only exact file paths: a directory or a glob fails setup
and `starship lint` (`starship/broad-oracle-test-waiver`).

A waiver stops when its entry expires, its trigger fires, or `starship check` reports a problem in the
entry. Any other `starship/` rule in `waiveLint`, such as `starship/tsconfig-floor`, fails setup and
`starship lint` (`starship/unhonored-waiver`), because no check would read the waiver.

A ledger path may hold literal brackets, parentheses, or braces, such as
`src/app/(dashboard)/[...slug]/page.tsx`. Starship reads the leading part of a path that exists on
disk literally and the rest as a glob, so `src/app/users/[userId]/*.tsx` works too. Quote a path
that holds brackets or braces inside `{ path: ... }` or `[...]`, where YAML gives them a meaning.

```yaml
- id: payments-oracles
  paths:
    - packages/payments/src
  reason: The payments vendor package predates strict ownership, and its decisions still sit in the HTTP client.
  trigger:
    kind: state
    check: Oracles own every module under packages/payments/src.
  expires: "2027-03-31"
  waiveOwnership:
    - path: packages/payments/src
  waiveLint:
    - rule: starship/io-imports
      path: packages/payments/src
  remove: Delete this entry once `starship oracle @acme/payments` passes without it.
  owner: payments-team
```

When `starship.config.ts` is missing or invalid, `starship check` fails immediately during setup
with exit code 2 and skips the remaining steps.

### Legacy packages without context docs

Declare the real kinds of legacy packages first and write their docs later: a sunset whose `waiveLint`
is `[{ rule: starship/context, path: contexts/** }]` waives the missing `GLOSSARY.md` and the missing
`CONTEXT-MAP.md` row of each `domain` and stateful `vendor` under `contexts/`. A package elsewhere,
such as `packages/domains/orders`, still needs both. The root `AGENTS.md`, `CONTEXT-MAP.md`, and
`GLOSSARY.md`, broken links, line caps, and `starship/glossary-redefinition` take no waiver.

### Allowed Markdown files

`starship/allowed-markdown` rejects each `.md` file that is not one of these:

- `AGENTS.md`, `CLAUDE.md`, `CONTEXT-MAP.md`, `GLOSSARY.md`, `README.md`, `CONTRIBUTING.md`,
  `SECURITY.md`, and `CHANGELOG.md` at the repository root
- files under `docs/`, `.github/`, `skills/`, `templates/`, `.agents/skills/`, `.claude/skills/`, and
  `.codex/skills/`, and under the directory of the repository that one of the skill directories links to
- `GLOSSARY.md` in the directory of a `domain`, of a `vendor` with a `db`, of any workspace that holds
  `*.oracle.test.*` files, or of a workspace that a `featuresFrom` names
- paths that `allowMarkdown` lists: a file, a directory, or a glob, such as `.changeset/**` or
  `packages/*/CHANGELOG.md`

It skips files git ignores, `node_modules`, and build output such as `dist` and `.next`. An active
sunset whose `waiveLint` names `starship/allowed-markdown` for a path downgrades the finding to a
warning.

`starship/glossary-redefinition` reads a term from a `##` or deeper heading with its definition below it, a
bold entry (`- **Term:** ...` or `**Term**: ...`), or a row of a table whose columns are named `Term` or
`Definition`. A term used inside another definition is not a definition, and an entry that only
points to the root `GLOSSARY.md` passes.

### rules

`Starship.rules([...])` adds the repository's own deny rules. `starship check` applies them to
manifest edges and `starship/boundary-imports` to imports, and `starship explain` prints them.

```ts
type CustomRule = {
  readonly id: string;
  readonly from: RuleSelector;
  readonly deny: DenySelector | [DenySelector, ...DenySelector[]];
  readonly why: string;
  readonly ways: [FixWay, ...FixWay[]];
  readonly example?: { readonly finding: string; readonly fixed: string };
  readonly allowTests?: boolean;
};

type DenySelector = PackagePattern | { readonly kind: [Kind, ...Kind[]] };

type FixWay = { readonly safety: "safe" | "care" | "person"; readonly text: string };
```

`id` has the form `<scope>/<name>` in lowercase and never starts with `starship/`. `deny` takes one
selector or a non-empty list. A `PackagePattern` is an exact package name (`@acme/legacy`), a glob
where `*` matches any run of characters other than `/` (`@vitest/*`), or a `node:` or `bun:`
module (`node:*`, `bun:test`). It matches the package name of an import specifier as written, so
`node:fs` matches `node:fs/promises` but never a bare `fs`. `allowTests: true` exempts
`devDependencies` and test files.

```ts
Starship.rules([
  {
    id: "acme/no-legacy-billing",
    from: { kind: ["domain"] },
    deny: "@acme/legacy-billing",
    why: "Billing moved to @acme/billing; the legacy package is read-only.",
    ways: [{ safety: "care", text: "Call the @acme/billing service instead." }],
  },
]),
```

### oxlint

Passes repository-specific Oxlint ignore patterns (repository-relative gitignore patterns),
top-level rule overrides (auto-scoped for kind-aware rules such as `oracle/require-oracle-tests`,
and preserving pack options when changing only severity), and file overrides through
`starship.config.ts`:

```ts
Starship.oxlint({
  ignorePatterns: ["apps/api/src/generated.ts"],
  rules: {
    "oracle/replayable-seed": ["error", { envPrefix: "APP" }],
  },
  overrides: [
    {
      files: ["apps/api/src/legacy.ts"],
      rules: { "starship/consistent-type-definitions": "off" },
    },
  ],
}),
```

`ignorePatterns` adds to the paths every config ignores:

- **Dependencies and build output:** `**/node_modules/**`, `**/dist/**`, `**/.turbo/**`,
  `**/.source/**`, `**/.alchemy/**`, and `**/.tanstack/**`.
- **Agent skills:** `**/.agents/skills/**`, `**/.claude/skills/**`, and `**/.codex/skills/**`, symlinks
  included.
- **Generated files:** `**/routeTree.gen.ts` (TanStack Router) and `**/worker-configuration.d.ts`
  (Wrangler).

List every other generated file yourself. Starship lints a file named `generated.ts`.
A test file that `ignorePatterns` hides still fails `starship lint` while `bun test` runs it (see
[the unlinted test file check](cli.md#lint)).

`starship/consistent-type-definitions` replaces `typescript/consistent-type-definitions`, and
exempts an `interface` inside `declare global` or `declare module`. An entry for the old name still
works: a severity applies to the Starship rule, and `["error", "interface"]` turns the Starship rule
off and Oxlint's on.

### externalImports

`starship/external-imports` runs in every config. It bans UI and HTTP server frameworks from
`domain`, `vendor`, `platform`, and `shared` workspaces, tests and type imports included:

- **UI:** `react`, `react-dom`, `react-native`, `react-router`, `react-router-dom`,
  `@react-router/*`, `@remix-run/*`, `@tanstack/*`, `next`, `expo-router`, `preact`, `vue`,
  `vue-router`, `nuxt`, `svelte`, `@sveltejs/*`, `solid-js`, `@solidjs/*`, `@angular/*`, and `astro`.
- **HTTP servers and jobs:** `hono`, `@hono/*`, `express`, `fastify`, `@fastify/*`, `koa`, `@koa/*`, `@hapi/hapi`, `@nestjs/*`, `elysia`, `@elysiajs/*`, `h3`, `nitro`, `nitropack`, `polka`, `restify`, `itty-router`, `@trpc/server`, `inngest`, and `@inngest/*`.

`Starship.externalImports(bans)` adds your own bans. `packages` takes package patterns, as
[custom rules](#rules) do, and `why` must not be empty:

```ts
Starship.externalImports([
  {
    packages: ["@sentry/*"],
    from: { kind: ["domain", "vendor"] },
    why: "the platform package owns error reporting",
  },
  {
    packages: ["node:*", "bun:*"],
    from: { kind: ["shared"] },
    why: "shared packages run in the browser",
    allowTests: true,
  },
]),
```

`allowFrameworks` lifts the built-in ban for the packages and workspaces an entry names. Your own
bans still apply there:

```ts
Starship.externalImports([], {
  allowFrameworks: [
    { packages: ["react"], from: "@acme/email", why: "React Email renders the messages." },
  ],
}),
```

## Programmatic `toOxlintConfig`

`starship lint` and `starship check` call `toOxlintConfig` internally from `starship.config.ts`.
Tests or custom tooling can still call `toOxlintConfig` programmatically:

```ts
type ToOxlintOptions = {
  readonly root: string;
  readonly waivers?: ReadonlyArray<{ readonly manifest: string; readonly specifier: string }>;
  readonly quarantinePaths?: ReadonlyArray<string>;
  readonly overrides?: ReadonlyArray<OxlintOverride>;
  readonly lintOverrides?: ReadonlyArray<OxlintOverride>;
  readonly jsPlugins?: ReadonlyArray<{ readonly name: string; readonly specifier: string }>;
  readonly extraRules?: Readonly<Record<string, RuleEntry>>;
  readonly ignorePatterns?: ReadonlyArray<string>;
  readonly externalImports?: ReadonlyArray<{
    readonly packages: ReadonlyArray<string>;
    readonly from: RuleSelector;
    readonly why: string;
    readonly allowTests?: boolean;
  }>;
};
```

| Option | Meaning |
| :--- | :--- |
| `root` | The repository root, usually `import.meta.dir`. Discovery and every repository-relative path start here. |
| `waivers` | Exact imports `starship/boundary-imports` allows; pass `sunsetImportWaivers(root)`. |
| `quarantinePaths` | Paths no new import may reach (`starship/no-quarantined-imports`); pass `quarantinedPaths(root)`. |
| `overrides`, `lintOverrides` | Oxlint overrides appended after Starship's, `overrides` first; pass `sunsetLintOverrides(root)` as `lintOverrides`. It returns one override per set of waived rules, with every path that waives that set in `files`. |
| `jsPlugins` | Extra Oxlint JS plugins. `createEffectJsPlugin()` and `createOracleJsPlugin()` turn on their packs' rules. |
| `extraRules` | Rule entries set last, over the packs. Starship adds the workspace table to the kind-aware rules: `starship/external-imports`, `starship/no-ambient-env`, `starship/io-imports`, `starship/no-db-reexport`, `starship/adapter-imports`, `starship/adapter-io`, `starship/adapter-branches`, `starship/driver-io`, `starship/page-script-isolation`, `starship/contract-boundary`, `starship/require-parser-tests`, `starship/require-read-tests`, `starship/require-schema-tests`, `starship/schema-module-only`, `starship/oracle-purity`, `starship/no-test-imports`, `starship/e2e-no-internal-imports`, `oracle/require-oracle-tests`, and the `starship-effect` rules `no-service-constructor-imports`, `no-effect-run`, `no-vendor-transport`, and `no-ambient-time-or-random`. |
| `ignorePatterns` | Globs added to [the defaults](#oxlint). |
| `externalImports` | External packages a selected workspace never imports (`starship/external-imports`), besides the built-in framework ban. |

When `Starship.sunsets({ file })` names another ledger, `starship lint` reads that file
automatically. Callers using `toOxlintConfig` directly pass that path as the second argument of
`sunsetImportWaivers`, `quarantinedPaths`, and `sunsetLintOverrides`. The
[getting-started guide](../getting-started.md#lint-configuration-in-starshipconfigts) shows a full
`starship.config.ts`.

The three readers return no waivers when the ledger does not exist. When it exists but is not
valid YAML or fails the `sunsets.yaml` schema, they throw an error that names the file and the
problem, so `starship lint` stops instead of linting without the waivers. YAML reserves `@` at
the start of a value: quote a `waiveLint` rule id that starts with it, as in
`{ rule: "@nkzw/no-instanceof", path: src/legacy.ts }`.
