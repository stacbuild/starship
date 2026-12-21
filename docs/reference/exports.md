# Exports reference

`@stacbuild/starship` publishes 27 subpath exports and two binaries. Each module lives in
`src/<module>/` and ships as bundled JavaScript with `.d.ts` types. `core` imports no other
module; `dag`, `lint`, and `context` import only `core`; `effect`, `oracle`, `papercut`, and
`sunset` import no other module and receive the workspace table as plain JSON rule options. Only
`cli` composes the modules.

| Binary | Runs |
| :--- | :--- |
| `starship` | The CLI: see the [CLI reference](cli.md). |
| `starship-lint` | The lint runner alone, with the same arguments as `starship lint`. |

## core

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship` | The same module as `/core`, so `starship.config.ts` imports `Starship` from the package root. |
| `@stacbuild/starship/core` | The `starship.config.ts` Effect Schema and the `Starship` builders, the six kinds, the packs, `compilePolicy`, the dependency, import, zone, allowed-path, and workspace evaluators, and `RuleMeta` with its Oxlint and CLI formatters. It imports no Bun or Node API. |

Every other reader (the DAG check, lint, and the oracle runner) judges through these
evaluators, so a rule means the same thing in `starship check` and in `starship lint`. See the
[config reference](config.md) for every option.

## dag

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/dag` | `loadStarshipConfig`, workspace discovery (`discoverWorkspaces`; a root `package.json` without `"workspaces"` is one workspace at `.`), `checkDag` over every manifest edge, Johnson's cycle search (`findCycles`), and `formatDag` for `starship dag`. |

## lint

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/lint` | `toOxlintConfig`, `createStarshipOxlintConfig`, the plugin names, rule metadata, config relocation and caching helpers (`relocateOxlintConfig`, `relocateOverrideGlob`, `rewriteArgsForRoot`, `escapeGlobPath`, `decodeOxlintRules`, `decodeOxlintOverrides`, `LINT_VALUE_FLAGS`, `writeLintConfigCache`, `pruneLintConfigCache`), and the runner functions. |
| `@stacbuild/starship/lint/config` | `toOxlintConfig`, `createStarshipOxlintConfig`, and the plugin name constants, without the runner and rule metadata that `/lint` adds. |
| `@stacbuild/starship/lint/plugin` | The Starship Oxlint JS plugin module: `boundary-imports`, `import-zone`, `allowed-paths`, `no-prose-comments`, `no-em-dash`, the test-integrity rules, `no-quarantined-imports`, `validator-not-function`, `external-imports`, `no-ambient-env`, `no-junk-drawer-files`, `file-size`, and `thin-shell`. `createStarshipOxlintConfig` registers it. |
| `@stacbuild/starship/lint/runner` | `runStarshipLint`: runs `bun lint` with the Starship flags, `--doctor` verification, and the unlinted test file guard. |
| `@stacbuild/starship/lint/test-files` | `TEST_FILES_GLOB` and `isTestFile`: the one definition of a test file that lint and its overrides share. |
| `@stacbuild/starship/lint/default-config` | Programmatic default Oxlint config object (`createStarshipOxlintConfig()`). When a directory has neither `starship.config.ts` nor a legacy Oxlint config, `starship lint` writes a relocated JSON fallback config instead of loading this module directly. |

## effect

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/effect` | `createEffectJsPlugin`, `EFFECT_RULES`, and `EFFECT_RULE_META`. `starship lint` loads the plugin automatically when `Starship.effect()` is in `packs`. |
| `@stacbuild/starship/effect/plugin` | The Effect Oxlint JS plugin module that `createEffectJsPlugin` points at. |
| `@stacbuild/starship/effect/tsconfig.json` | The tsconfig a host extends. It extends `tsconfig.base.json` and adds nothing. |
| `@stacbuild/starship/effect/tsconfig.base.json` | The compiler options: strict mode, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, bundler resolution, and the `@effect/language-service` plugin that `effect-tsgo` reads. |

Two tsconfig exports keep the public name stable. Hosts extend `tsconfig.json`, so Starship can
change how it composes the options behind that name without a host editing its `extends`.
`tsconfig.base.json` holds the options; Starship's own root `tsconfig.json` extends it directly,
and a host may too. Run diagnostics with `effect-tsgo tsc --noEmit` from `@effect/tsgo`.

## oracle

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/oracle` | The oracle runtime for `*.oracle.test.ts` files: the `@tanstack/oracles` API (`oracleProperty`, `differs`, `pass`, `scheduleFrom`, `useOracleClock`, and the rest), fast-check as `fc`, and `runOracleEffect`. |
| `@stacbuild/starship/oracle/route` | `oracleRoute`, `oracleRouteOf`, and `oracleFixedSeed` without Node built-ins, for modules that run in a browser or a native app. |
| `@stacbuild/starship/oracle/vitest` | `createOracleVitestConfig` and `renderOracleVitestConfig`, for a custom `--config` that adds setup files. |
| `@stacbuild/starship/oracle/runner` | `runOracle` and `parseOracleArgs`: the gap check behind `starship oracle`. |
| `@stacbuild/starship/oracle/lock` | `checkOracleLock`, `writeOracleLock`, and `extractOracleLaws`: the law lock behind `starship check` and `starship oracle lock`. |
| `@stacbuild/starship/oracle/lint` | `createOracleJsPlugin`, `ORACLE_RULES`, and `ORACLE_RULE_META`. `starship lint` loads the plugin automatically when `Starship.oracle()` is in `packs`. |
| `@stacbuild/starship/oracle/plugin` | The oracle Oxlint JS plugin module that `createOracleJsPlugin` points at. |
| `@stacbuild/starship/oracle/files` | `ORACLE_FILES_GLOB`, `SMOKE_FILES_GLOB`, and the file classifiers the runner and the lint rules share. |
| `@stacbuild/starship/oracle/node-path-hook` | The Node module resolution hook that lets `starship oracle` load the Vitest and fast-check installed beside Starship in a package that declares neither. It needs Node 22.15.0 or later. |

`@tanstack/oracles`, Vitest, fast-check, and esbuild are optional peer dependencies of
`@stacbuild/starship`: a repository that turns on `Starship.oracle()` installs them beside
Starship, and every other repository skips them. Only `@stacbuild/starship/oracle`,
`@stacbuild/starship/oracle/route`, and `starship oracle` load them; `starship check`, `lint`,
`dag`, `explain`, and `init` run without them. When one is missing and the config declares
`Starship.oracle()` or a package holds an oracle file, `starship oracle` exits 2 and prints the
`bun add` command that installs all four. Oracle files import them only through
`@stacbuild/starship/oracle` (`oracle/no-direct-tanstack`).

## context

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/context` | `checkContext` (required files, line caps of 150, 100, and 300, live relative links in the context files, `README.md`, and `docs/**/*.md`, and a `CONTEXT.md` and map row for every `domain` and stateful `vendor`) and `checkProse` (em-dashes and mechanical prose tells). |

## sunset

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/sunset` | The `sunsets.yaml` Effect Schema and `sunsetsJsonSchema`, `checkSunsets`, `evaluateSunsets`, and the lint helpers `sunsetImportWaivers`, `quarantinedPaths`, and `sunsetLintOverrides` that `starship lint` wires into `toOxlintConfig`. |

## papercut

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/papercut` | The `papercuts.yaml` Effect Schema and `papercutsJsonSchema`, `checkPapercuts` (schema and unique ids; entries older than 30 days warn), and `triagePapercuts`, which groups entries by `area`. |

## cli

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/cli` | Command entrypoints and helpers: `runCheckCommand` (full async `starship check` including `lint` and `oracle`), `runLint`, `runOracleCommand`, the synchronous subset (`runCli`, `runCheck`, `runFastCheck`, `runDag`, `runExplain`, `runInit`, `runOracleLock`, `runSchemas`, `runPapercutTriage`), plus `checkSetup`, `SETUP_RULE_META`, `generateLintConfig`, `parseCheckArgs`, `CHECK_STEPS`, `FAST_CHECK_STEPS`, `enabledCheckSteps`, `ruleSources`, and `starshipVersion`. |
| `@stacbuild/starship/package.json` | The package manifest. Starship resolves its own skills, templates, schemas, and version through it. |
