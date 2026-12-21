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
      "@acme/api": { kind: "app" },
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

type Kind = "app" | "domain" | "vendor" | "platform" | "shared" | "tooling";
```

`PackageName` is a lowercase npm name such as `@acme/orders`. `RelativePath` is a path with no
leading `/`, no drive letter, and no `..` segment. A path may be a file, a directory, or a glob.

`Starship.define` fails when:

- `packs` holds neither `Starship.core()` nor `Starship.boundaries()`, or names a pack more than
  once;
- a workspace declares `db` without `Starship.database()` in `packs`;
- `db` sits on a kind other than `domain` or `vendor`, or `ui` on a kind other than `app`;
- a zone name repeats, or `allowZones` or `denyZones` names an undeclared zone;
- a custom rule id repeats, starts with `starship/`, or denies an empty list;
- an `externalImports` ban lists no package, or a package pattern is malformed;
- an oracle `strict` rule names neither `kind` nor `packages`.

## Workspaces

```ts
type WorkspaceDecl = {
  readonly kind: Kind;
  readonly db?: string;
  readonly ui?: { readonly serverPaths: [RelativePath, ...RelativePath[]]; readonly allowServer: ReadonlyArray<PackageName> };
  readonly zones?: ReadonlyArray<ZoneRule>;
  readonly allowedPaths?: [RelativePath, ...RelativePath[]];
};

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
| `kind` | The workspace's layer. Dependencies point down: `app` -> `domain` or `vendor` -> `platform` -> `shared`; `tooling` serves every kind from `devDependencies` and tests. |
| `db` | The database slice a `domain` or stateful `vendor` owns. It needs `Starship.database()`. |
| `ui` | On a browser `app`: browser files import only `shared` packages, and files under `serverPaths` may also import the packages `allowServer` lists. |
| `zones` | Internal layers by package-relative path. A zone imports only the zones in `allowZones` when set, never those in `denyZones`, and with `allowExternal: false` no file outside every zone. Lint checks relative imports (`starship/import-zone`). A file belongs to the first zone that holds it (see [Precedence](#precedence)). |
| `allowedPaths` | The only package-relative paths a linted non-test file may live under (`starship/allowed-paths`). |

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
        kind: "app",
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
| `Starship.deadCode(options?)` | `{ entry?: ReadonlyArray<RelativePath>; ignore?: ReadonlyArray<RelativePath>; exports?: boolean; types?: boolean; packageExports?: "public" \| "internal" }` |
| `Starship.testing(options?)` | `{ testBlocks?: ReadonlyArray<string> }` |
| `Starship.prose(options?)` | `{ exclude?: ReadonlyArray<RelativePath>; comments?: boolean }` |
| `Starship.database(options)` | `{ package: PackageName; schemaPrefix?: string; runtimeSubpath?: string; allowedSubpaths?: ReadonlyArray<string>; banOrmInApps?: ReadonlyArray<PackageName> }` |
| `Starship.effect(options?)` | `{ hosts?: ReadonlyArray<PackageName>; banVendorTransport?: boolean; deterministicKinds?: ReadonlyArray<Kind> }` |
| `Starship.ambientEnv(options?)` | `{ envModules?: ReadonlyArray<{ source: string; imports: [string, ...string[]] }>; allow?: ReadonlyArray<RuleSelector> }` |
| `Starship.oracle(options?)` | `{ testHarnesses?: ReadonlyArray<PackageName>; strict?: ReadonlyArray<OracleStrictRule>; lock?: { file?: RelativePath; exclude?: [string, ...string[]] }; maxStatementChars?: number; banFakeAttribution?: boolean }` |
| `Starship.thinShell(options)` | `{ budgets: [{ maxBranches: number; paths: [RelativePath, ...RelativePath[]] }, ...] }` |
| `Starship.fileSize(options)` | `{ budgets: [{ max: number; paths: [RelativePath, ...RelativePath[]] }, ...] }` |
| `Starship.sunsets(options?)` | `{ file?: RelativePath }` |
| `Starship.papercuts(options?)` | `{ file?: RelativePath }` |
| `Starship.context(options?)` | `{ agentsMaxLines?: number; contextMapMaxLines?: number; domainContextMaxLines?: number }` |
| `Starship.rules(rules)` | `[CustomRule, ...CustomRule[]]` |
| `Starship.oxlint(options?)` | `{ ignorePatterns?: ReadonlyArray<RelativePath>; rules?: Record<string, RuleEntry>; overrides?: ReadonlyArray<OxlintOverride> }` |
| `Starship.externalImports(bans)` | `ReadonlyArray<{ packages: [PackagePattern, ...PackagePattern[]]; from: RuleSelector; why: string; allowTests?: boolean }>` |

```ts
type RuleSelector = PackageName | { readonly kind: [Kind, ...Kind[]] };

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
```

Every number is a positive integer.

### Pyramid packs

The seven pyramid packs each own one rung of the policy: a disjoint set of lint rules or one
`starship check` step. `packLayers(config)` resolves them for every consumer.

| Pack | Owns | Defaults |
| :--- | :--- | :--- |
| `boundaries` | The `dag` step (kind matrix, cycles, isolation, coverage, db rules, UI server paths, custom rules on manifest edges, shadowed zones) and the lint rules `starship/boundary-imports`, `import-zone`, `allowed-paths`, and `no-quarantined-imports` | none |
| `tsconfig` | The `tsconfig` step | `relax: []`, `exclude: []` |
| `lintBugs` | The bug lint rules: correctness, soundness bans (`no-explicit-any`, `no-non-null-assertion`, `no-unsafe-*`), `eqeqeq`, React correctness and the hook rules, and every rule that needs type information | `typeAware: true` |
| `lintStyle` | The style lint rules, including `typescript/consistent-type-definitions` and `starship/no-junk-drawer-files`. None needs type information. | none |
| `deadCode` | The `deadcode` step | `entry: []`, `ignore: []`, `exports: true`, `types: true`, `packageExports: "public"` |
| `testing` | The test-integrity rules in the test-file override | `testBlocks: []` |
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
declared workspace, nested ones included, minus `exclude`:

| Rule | Reports |
| :--- | :--- |
| `starship/tsconfig-missing` | A declared workspace holds a `.ts`, `.tsx`, `.mts`, or `.cts` file and no `tsconfig.json`. |
| `starship/tsconfig-unresolved` | A tsconfig or a file its `extends` chain names cannot be read, parsed, or resolved, or the chain cycles. |
| `starship/tsconfig-floor` | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, `noImplicitOverride`, or `noFallthroughCasesInSwitch` does not resolve to `true` and `relax` does not list it, or a strict sub-flag such as `strictNullChecks` resolves to `false`. |
| `starship/tsconfig-effect-plugin` | With `Starship.effect()`: no `@effect/language-service` plugin sets `ignoreEffectSuggestionsInTscExitCode: false`. |

`extends` may be a string or an array; package specifiers resolve through `exports`.
`compilerOptions` merge child over parent, and each finding names the file in the chain that set
the value. `strict` and its sub-flags never relax; record each relaxed flag in `sunsets.yaml`
with the trigger that removes it. Target, lib, module, paths, and emit settings stay the host's.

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
| `starship/unused-export` | An export of a reached, non-public file that no reached module imports. |

Entries are package `exports`, `main`, `module`, `types`, `browser`, `bin`, and `imports`
targets, files the root and workspace `scripts` name, `<workspace>/scripts/*`, `*.config.*` files
and `alchemy.run.ts`, TanStack Start and Router files, tests, `.d.ts` files, files a tool loads
by path, and the `entry` paths. Every export of a package entry point, a config file, a path-loaded
file, or an `ignore` path counts as used. Add `entry` for Vite `index.html` script entrypoints,
`bunfig.toml` `[test] preload` files, or source entrypoints when `package.json` points only at an
untracked `dist/` build output.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `entry` | `[]` | More entry paths, such as a file a tool loads by name. |
| `ignore` | `[]` | Paths never reported, such as templates and fixtures. |
| `exports` | `true` | `false` reports dead files only. |
| `types` | `true` | `false` leaves type-only exports out. |
| `packageExports` | `"public"` | `"internal"` stops counting package `exports` targets as public, so their unused exports are reported too. |

A non-literal `import()` in a workspace's production code turns off dead-file findings there and
prints a note. An active sunset whose `waiveLint` names either rule for a path downgrades the
finding to a warning.

### testing

Turns on the test-integrity rules in test files: no module mocks, real timers, source reads, inline
lint disables, focused or skipped tests, or tests without an assertion. `testBlocks` adds the
repository's own test helpers to `it.effect`, `it.scoped`, and `it.live`, the blocks that count as
tests for `expect-expect`.

### prose

Turns on the `prose` step and `starship/no-prose-comments`. The step reads every text file git
lists, skipping binary files, symlinks, lockfiles, `.git`, `node_modules`, `.turbo`, `.output`,
`.wrangler`, `.next`, `dist`, `build`, `coverage`, and the linked skill directories. It reports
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
| `runtimeSubpath` | `"runtime"` | The connection subpath. Only apps, Effect `hosts`, tooling, and tests import it (`starship/db-runtime-subpath`). |
| `allowedSubpaths` | `[]` | Other subpaths every slice owner may import. |
| `banOrmInApps` | `[]` | ORM packages apps never import outside tests (`starship/db-no-orm-in-apps`). |

### effect

Turns on the `starship-effect/*` rules and automatically loads the Effect Oxlint plugin.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `hosts` | `[]` | Packages that may run Effects (`no-effect-run`) and open database connections; a `platform` host may also use ambient time and randomness. |
| `banVendorTransport` | `false` | Turns on `starship-effect/no-vendor-transport`: vendor clients depend on `HttpClient.HttpClient`. |
| `deterministicKinds` | `["domain", "shared"]` | Kinds that may not import live layers or use ambient time and randomness. Every `vendor`, and every `platform` outside `hosts`, also bans ambient time and randomness. |

### ambientEnv

Turns on `starship/no-ambient-env`: no `process.env`, `Bun.env`, `Deno.env`, or
`import.meta.env` reads outside the workspaces `allow` selects and outside tests. `envModules`
adds modules whose named imports count as ambient reads, such as
`{ source: "cloudflare:workers", imports: ["env"] }`.

### oracle

Turns on the `oracle/*` rules and automatically loads the oracle Oxlint plugin.

| Option | Default | Meaning |
| :--- | :--- | :--- |
| `testHarnesses` | `["@effect/vitest"]` | Packages whose `it` and `test` register tests, for `oracle/no-unit-test`. |
| `strict` | `[]` | Rules that make `starship oracle` fail the packages they select on code no oracle owns. `exclude` holds thin I/O adapter paths whose unowned mutants do not fail the run. |
| `lock` | off | `starship check` compares every law with the lock file (default `oracles.lock`), and passes without the file while no law exists. `exclude` takes package-name globs whose laws stay out of the lock. Turn it on with `lock: {}`. |
| `maxStatementChars` | off | Turns on `oracle/law-concise`: each `law.statement` has at most this many characters. |
| `banFakeAttribution` | `false` | Turns on `oracle/no-fake-attribution`: no approval stamp such as `Decision by <name> (GitHub <login>)` in `law.authority`. |

### thinShell

Turns on `starship/thin-shell`. Each function in a non-test file under `paths` has at most
`maxBranches` branch points: `if`, `?:`, a `case` with a test, loops, `&&`, and `||` count; `??`
does not, and a nested function counts on its own. Paths are repository-relative, and the last
budget whose paths match a file wins.

```ts
Starship.thinShell({ budgets: [{ maxBranches: 6, paths: ["packages/*/src/http/**"] }] }),
```

### fileSize

Turns on `starship/file-size`. Each non-test file under `paths` has at most `max` lines of code;
blank and comment-only lines do not count. Paths are repository-relative, and the last budget
whose paths match a file wins, so list the general budget first and its exceptions after it.

### sunsets, papercuts, and context

`starship check` runs a check only when its pack is in `packs`.

| Pack | `starship check` runs | Options |
| :--- | :--- | :--- |
| `sunsets` | Schema, orphaned paths, satisfied triggers, and passed `expires` dates in the ledger | `file`, default `sunsets.yaml` |
| `papercuts` | Schema and unique ids in the ledger; entries older than 30 days warn | `file`, default `papercuts.yaml` |
| `context` | Required context files, line caps, live links, template placeholders, and a `CONTEXT.md` and map row per `domain` and stateful `vendor`. The prose rules belong to the `prose` step. | `agentsMaxLines` (150), `contextMapMaxLines` (100), `domainContextMaxLines` (300) |

When `starship.config.ts` is missing or invalid, `starship check` fails immediately during setup
with exit code 2 and skips the remaining steps.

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
  ignorePatterns: ["**/.tanstack/**", "**/routeTree.gen.ts"],
  rules: {
    "oracle/replayable-seed": ["error", { envPrefix: "APP" }],
  },
  overrides: [
    {
      files: ["apps/api/src/index.ts"],
      rules: { "typescript/consistent-type-definitions": "off" },
    },
  ],
}),
```

### externalImports

Bans external packages from selected workspaces (`starship/external-imports`). `packages` takes
package patterns, as [custom rules](#rules) do, and `why` must not be empty:

```ts
Starship.externalImports([
  {
    packages: ["react", "@tanstack/*"],
    from: { kind: ["domain", "vendor"] },
    why: "domain and vendor packages stay transport-neutral",
  },
  {
    packages: ["node:*", "bun:*"],
    from: { kind: ["shared"] },
    why: "shared packages run in the browser",
    allowTests: true,
  },
]),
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
| `overrides`, `lintOverrides` | Oxlint overrides appended after Starship's, `overrides` first; pass `sunsetLintOverrides(root)` as `lintOverrides`. |
| `jsPlugins` | Extra Oxlint JS plugins. `createEffectJsPlugin()` and `createOracleJsPlugin()` turn on their packs' rules. |
| `extraRules` | Rule entries set last, over the packs. Starship adds the workspace table to the kind-aware rules: `starship/external-imports`, `starship/no-ambient-env`, `oracle/require-oracle-tests`, and the `starship-effect` rules `no-service-constructor-imports`, `no-effect-run`, `no-vendor-transport`, and `no-ambient-time-or-random`. |
| `ignorePatterns` | Globs added to the defaults (`**/node_modules/**`, `**/dist/**`, `**/.turbo/**`). |
| `externalImports` | External packages a selected workspace never imports (`starship/external-imports`). |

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
