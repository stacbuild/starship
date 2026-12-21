# Configuration reference

A repository declares its architecture once, in a root `starship.config.ts` that default-exports
`Starship.define(...)`. Starship compiles its Oxlint config directly from the same file into
`node_modules/.starship/`. No `package.json` carries a `"starship"` block, and no separate
`oxlint.config.ts` is needed.

The shapes below are the input types of the Effect Schemas in `src/core/schema.ts` and
`src/lint/config.ts`. `Starship.define` decodes the input at load time and rejects unknown keys.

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

- `packs` lacks `Starship.core()`, or names a pack more than once;
- a workspace declares `db` without `Starship.database()` in `packs`;
- `db` sits on a kind other than `domain` or `vendor`, or `ui` on a kind other than `app`;
- a zone name repeats, or `allowZones` or `denyZones` names an undeclared zone;
- a custom rule id repeats, or an oracle `strict` rule names neither `kind` nor `packages`.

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
| `zones` | Internal layers by package-relative path. A zone imports only the zones in `allowZones` when set, never those in `denyZones`, and with `allowExternal: false` no file outside every zone. Lint checks relative imports (`starship/import-zone`). |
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

## Packs

Packs are plain data; each appears at most once. `Starship.core()` is required.

| Builder | Input type |
| :--- | :--- |
| `Starship.core()` | none |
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

```ts
type RuleSelector = PackageName | { readonly kind: [Kind, ...Kind[]] };

type OracleStrictRule = {
  readonly kind?: [Kind, ...Kind[]];
  readonly packages?: [PackageName, ...PackageName[]];
  readonly exclude?: [RelativePath, ...RelativePath[]];
};
```

Every number is a positive integer.

### core

Required, with no options. The core policy always applies: the kind matrix, acyclicity, `domain`
and `vendor` isolation, browser-safe `shared` packages, the raw `fetch` ban in domains, and
workspace coverage in `starship check`, plus import boundaries, zero prose comments, and test
integrity in lint.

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
| `context` | Required context files, line caps, live links, a `CONTEXT.md` and map row per `domain` and stateful `vendor`, and the prose rules | `agentsMaxLines` (150), `contextMapMaxLines` (100), `domainContextMaxLines` (300) |

When `starship.config.ts` is missing or invalid, `starship check` fails immediately during setup
with exit code 2 and skips the remaining steps.

### rules

`Starship.rules([...])` adds the repository's own deny rules. `starship check` applies them to
manifest edges and `starship/boundary-imports` to imports, and `starship explain` prints them.

```ts
type CustomRule = {
  readonly id: string;
  readonly from: RuleSelector;
  readonly deny: RuleSelector;
  readonly why: string;
  readonly ways: [FixWay, ...FixWay[]];
  readonly example?: { readonly finding: string; readonly fixed: string };
  readonly allowTests?: boolean;
};

type FixWay = { readonly safety: "safe" | "care" | "person"; readonly text: string };
```

`id` has the form `<scope>/<name>` in lowercase and never starts with `starship/`. `deny` may name
an external package. `allowTests: true` exempts `devDependencies` and test files.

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

Bans named external packages from selected workspaces (`starship/external-imports`):

```ts
Starship.externalImports([
  {
    packages: ["react", "@tanstack/*"],
    from: { kind: ["domain", "vendor"] },
    why: "domain and vendor packages stay transport-neutral",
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
