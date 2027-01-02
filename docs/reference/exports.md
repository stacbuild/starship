# Exports reference

`@stacbuild/starship` publishes 39 subpath exports and three binaries. Each module lives in
`src/<module>/` and ships as bundled JavaScript with `.d.ts` types. `core` imports no other
module; `dag`, `lint`, and `context` import only `core`; `tsconfig` imports `core` and `dag`;
`deadcode` imports `core`, `dag`, and `tsconfig`; `oracle` imports only `core`, for the test-file
grammar and the placement matrix; `testing` imports only `core`, for the test-file globs; `effect`, `papercut`, and `sunset` import no other module.
`effect` and `oracle` receive the workspace table as plain JSON rule options. Only `cli` composes
the modules.

| Binary | Runs |
| :--- | :--- |
| `starship` | The CLI: see the [CLI reference](cli.md). |
| `starship-lint` | The lint runner alone, with the same arguments as `starship lint`. |
| `starship-test` | `bun test` with the real-time guard, a time limit, process cleanup, and an optional PostgreSQL server: see [Test Effect code with bun test](../guides/test-with-bun.md). |

## core

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship` | The same module as `/core`, so `starship.config.ts` imports `Starship` from the package root. |
| `@stacbuild/starship/core` | The `starship.config.ts` Effect Schema and the `Starship` builders (`Starship.ioWalls` and `Starship.e2e` included), the seven kinds with `STRICT_KINDS` and `SHELL_KINDS`, `RuntimeTarget`, the packs (`IoWallsPack`, `AdapterBudget`, `E2ePack`, `E2eCoverageConfig`, and the rest) and `packLayers`, `compilePolicy`, the dependency, import, zone, shadowed-zone, allowed-path, workspace, tsconfig-floor, and strict-ownership evaluators, `hasDomainReads` (whether a `domain` workspace turns on `src/reads/**`), `hasSharedSchemas` (whether a `shared` one turns on `src/schemas/**`), `hasVendorParsers` and `hasVendorDrivers` (whether a `vendor` workspace turns on `src/parsers/**` or `src/drivers/**`), the package and module patterns (`PackagePattern`, `matchPackagePattern`, `ModulePattern`, `matchModulePattern`, `exportTargets`), the test-file grammar (below), and `RuleMeta` with its Oxlint and CLI formatters. It imports no Bun or Node API. |

Every other reader (the DAG check, lint, and the oracle runner) judges through these
evaluators, so a rule means the same thing in `starship check` and in `starship lint`. See the
[config reference](config.md) for every option.

The test-file grammar lives in `src/core/test-kinds.ts`, and `/lint/test-files` and
`/oracle/files` re-export it, so lint, the oracle runner, and a host's own test runner agree on
what each file is:

| Export | Purpose |
| :--- | :--- |
| `TEST_KINDS` | `["oracle", "contract", "e2e"]`, and the `TestKind` type. |
| `TEST_FILES_GLOB`, `ORACLE_FILES_GLOB`, `CONTRACT_FILES_GLOB`, `E2E_FILES_GLOB`, `TESTKIT_FILES_GLOB` | Case-insensitive globs for every test file, each test kind, and testkits, over every TypeScript and JavaScript extension. Pass a kind's glob to `bun test --path-ignore-patterns` to keep it out of an ordinary run. |
| `isTestFile`, `isOracleFile`, `isContractFile`, `isE2eFile`, `isTestkitFile`, `isTestSupportFile` | Path classifiers. `isTestSupportFile` is true for a test file or a testkit. |
| `isSourceFile`, `isDeclarationFile`, `isProductionFile`, `SOURCE_EXTENSIONS` | A production file is a source file that is neither a `.d.ts` file nor test support, so `starship oracle` never mutates a testkit. |
| `testKindOf` | The kind of a test file (`"oracle"`, `"contract"`, `"e2e"`, or `"generic"`), or `undefined` for a file that is not a test. |
| `evaluateTestPlacement` | The placement matrix behind `oracle/require-oracle-tests`: given a workspace kind, a package-relative file, its `ui.serverPaths`, `checkUiBrowserPureModules` (true when a `ui` allows contract tests only under its `ui.serverPaths`, not anywhere), `domainReads` (true when the `domain` allows contract tests under `src/reads/**`), `sharedSchemas` (true when the `shared` package allows them under `src/schemas/**`), `vendorParsers` and `vendorDrivers` (true when the `vendor` allows contract tests under `src/parsers/**` or `src/drivers/**`), and whether the workspace is an E2E workspace, it returns `{ allowed: true }` or the reason and detail of the finding (`TestPlacement`, `TestPlacementInput`, `TestPlacementReason`). |

`starship next` decides through pure functions in `src/core/objective.ts` and
`src/core/ladder.ts`, which `/core` exports, so the order it applies is owned by oracle laws:

| Export | Purpose |
| :--- | :--- |
| `Objective` | The Effect Schema tagged union of the five objectives: `Setup`, `HumanGate`, `Cluster`, `Rung`, and `Done`. Build one with `Objective.cases.<Tag>.make` and branch with `Objective.match`. |
| `NextReport`, `NextError`, `NextOutput` | The `starship next --json` report (version, status, objective, remaining clusters and findings, rung states, and evaluated and skipped steps), its error shape, and their union. Decode stdout with `Schema.decodeUnknownSync(Schema.fromJsonString(NextOutput))`. |
| `PyramidLayer`, `FixClass`, `NextStep`, `SetupBlocks`, `NEXT_RULES` | The ranking vocabulary: layers `inputs`, `architecture`, `static`, `specs`, and `context`; fix classes `blocking`, `structural`, `local`, and `cosmetic`; the check steps; and the rule ids `next` gives findings that have no rule of their own, such as `starship/lint-run`, `starship/type-error`, and `oracle/failure`. |
| `classifyRule` | The layer and fix class of a rule id. A custom rule id is `architecture`, `structural`. |
| `clusterFindings`, `rankClusters` | Group findings by rule and scope into clusters of at most 5 files and 10 samples, and sort clusters by layer, fix class, workspace kind, findings, rule id, and key. |
| `chooseObjective` | The one objective: a setup finding, then the oracle-lock gate, then the top cluster (or a person-only gate), then the next rung, else `Done`. |
| `RungId`, `rungStates`, `nextRung` | The adoption ladder: every rung's state (`on`, `missing`, or `skipped` with a reason) for a config and the `RepoSignals` the CLI scans, and the first missing rung with its `starship.config.ts` snippet. |

## dag

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/dag` | `loadStarshipConfig`, workspace discovery (`discoverWorkspaces`; a root `package.json` without `"workspaces"` is one workspace at `.`), `checkDag` over every manifest edge, Johnson's cycle search (`findCycles`), and `formatDag` for `starship dag`. |

## lint

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/lint` | `toOxlintConfig`, `createStarshipOxlintConfig`, the plugin names, rule metadata, config relocation and caching helpers (`relocateOxlintConfig`, `relocateOverrideGlob`, `rewriteArgsForRoot`, `escapeGlobPath`, `decodeOxlintRules`, `decodeOxlintOverrides`, `LINT_VALUE_FLAGS`, `writeLintConfigCache`, `pruneLintConfigCache`), the runner functions, and `evaluateAdapterLocks` with `DEFAULT_ADAPTER_MAX_BRANCHES` (6) and `DEFAULT_ADAPTER_MAX_FILE_BRANCHES` (12): it parses one file and reports whether it is a `src/repo` or `src/http` adapter and whether it passes Lock B1 and Lock B2, the predicate `starship oracle` uses to leave passing adapters out of strict ownership. A `*.page-script.{ts,mts,cts}` file under `src/http` passes both. `databaseReexporters` lists the workspace packages that re-export a database module. `branchSites` lists a function's branch points by line and kind, counted as Lock B2 counts them; `kindMove` and `withKindMove` give the `[care]` move for a `kind-matrix`, `domain-vendor-isolation`, or `tooling-no-prod-import` finding's exact pair of kinds. `decodeLintReport` decodes the JSON report `bun lint --format=json` writes (`LintReport`, `LintDiagnostic`), and `ruleIdOf` names a diagnostic's rule id: the `starship explain` pointer in its message when there is one, else its code (`eslint(no-debugger)` is `no-debugger`, `typescript(no-explicit-any)` is `typescript/no-explicit-any`). |
| `@stacbuild/starship/lint/config` | `toOxlintConfig`, `createStarshipOxlintConfig`, and the plugin name constants, without the runner and rule metadata that `/lint` adds. |
| `@stacbuild/starship/lint/plugin` | The Starship Oxlint JS plugin module: `boundary-imports`, `import-zone`, `allowed-paths`, `no-prose-comments`, the test-integrity rules, the anti-tautology rules (`no-test-doubles`, `no-snapshot-tests`, `no-dom-render-tests`), `no-vitest`, `contract-boundary`, `require-parser-tests`, `require-read-tests`, `require-schema-tests`, `schema-module-only`, `no-test-imports`, `no-quarantined-imports`, `validator-not-function`, `external-imports`, `no-ambient-env`, `no-junk-drawer-files`, `consistent-type-definitions`, `file-size`, `thin-shell`, `max-lines-per-function`, `no-pure-modules-in-shell`, the I/O walls (`io-imports`, `no-db-reexport`, `adapter-imports`, `adapter-io`, `adapter-branches`, `driver-io`), `page-script-isolation`, `oracle-purity`, and the E2E rules (`e2e-no-retries`, `e2e-no-blind-sleeps`, `e2e-no-internal-imports`). `createStarshipOxlintConfig` registers it. The plugin no longer defines `no-em-dash`: the `prose` check step owns em-dashes, and `starship check` flags a config or sunset that still names the retired rule (`starship/retired-lint-rule`). |
| `@stacbuild/starship/lint/runner` | `runStarshipLint`: runs `bun lint` with the Starship flags (`--no-type-aware` instead of `--type-aware` when the generated config skips type information), `--doctor` verification, and the unlinted test file guard. |
| `@stacbuild/starship/lint/test-files` | The test-file grammar from `core` (globs, `TEST_KINDS`, `testKindOf`, and the classifiers), plus `TEST_FILES` and `TEST_SUPPORT_FILES`, the glob lists of the test-file and test-support overrides. |
| `@stacbuild/starship/lint/default-config` | Programmatic default Oxlint config object (`createStarshipOxlintConfig()`). When a directory has neither `starship.config.ts` nor a legacy Oxlint config, `starship lint` writes a relocated JSON fallback config instead of loading this module directly. |

## tsconfig

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/tsconfig.json` | The strict preset a host extends when it does not use Effect. It extends `tsconfig.base.json` and adds nothing. |
| `@stacbuild/starship/tsconfig.base.json` | The strict compiler options: target and lib `es2024`, empty `types` (hosts list their runtime types such as `"types": ["bun"]`), bundler resolution, `verbatimModuleSyntax`, `isolatedModules`, `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitOverride`, and `noFallthroughCasesInSwitch`. |
| `@stacbuild/starship/tsconfig` | `checkTsconfigs`, the `tsconfig` check step: it resolves each tracked `tsconfig.json` and `tsconfig.*.json` in a declared workspace through its `extends` chain (`resolveTsconfig`, `tsconfigResolver`) and judges it with the core floor evaluator. |

## deadcode

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/deadcode` | `checkDeadCode`, the `deadcode` check step: it scans every tracked source file with `oxc-parser` (`scanModule`), resolves its imports, collects the entries (package exports, bins, scripts, configs, tests, and files a tool loads by path), and reports `starship/dead-file`, `starship/misnamed-test-file`, and `starship/unused-export` through `findDeadCode`, and `starship/shared-single-consumer` through `findSharedSingleConsumers`. `repoResolver` returns the resolver it uses, which the `e2e` step shares. |

## effect

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/effect` | `createEffectJsPlugin`, `EFFECT_RULES`, and `EFFECT_RULE_META`, with the [domain core rules](config.md#domain-core) `starship-effect/domain-core-imports`, `no-domain-mutable-state`, `immutable-domain-signatures`, and `compose-domain-layers`. `starship lint` loads the plugin automatically when `Starship.effect()` is in `packs`. |
| `@stacbuild/starship/effect/plugin` | The Effect Oxlint JS plugin module that `createEffectJsPlugin` points at. |
| `@stacbuild/starship/effect/tsconfig.json` | The strict Effect-native tsconfig for `service`, `domain`, `vendor`, `platform`, and `shared` packages. It extends `tsconfig.base.json` and adds nothing. |
| `@stacbuild/starship/effect/tsconfig.base.json` | Extends `tsconfig.hybrid.json` and adds the 10 plain-JS-outside-Effect rules (`asyncFunction`, `newPromise`, `nodeBuiltinImport`, `processEnv`, `cryptoRandomUUID`, `globalConsole`, `globalDate`, `globalFetch`, `globalRandom`, `globalTimers`) as errors (149 rules total). In test and testkit files, `asyncFunction` and `strictEffectProvide` are off. In `*.page-script.{ts,mts,cts}` files, [fifteen rules](config.md#effect-overrides-in-tests-and-page-scripts) are off. |
| `@stacbuild/starship/effect/tsconfig.hybrid.json` | The Effect tsconfig for `ui` and `tooling` packages: the strict options of `@stacbuild/starship/tsconfig.base.json` plus the `@effect/language-service` plugin with exit-code flags locked to `false` and 139 rules at `error` severity (leaving the 10 outside-Effect rules off while keeping their `*InEffect` counterparts on). In test and testkit files (`*.test.ts`, `*.test.tsx`, `*.testkit.ts`, `*.testkit.tsx`), `strictEffectProvide` is off, and in `*.page-script.{ts,mts,cts}` files the fifteen page-script rules are. `allowedUnstableApis` lists the unstable Effect modules that `unstableApiUsage` accepts, such as `effect/http`, `effect/jose`, `effect/sql`, and `@effect/sql-pg`, each with its submodules. |

Each preset has a stable public name. Core and backend packages extend
`@stacbuild/starship/effect/tsconfig.json`; `ui` and `tooling` packages may extend
`@stacbuild/starship/effect/tsconfig.hybrid.json`. `starship typecheck` runs the diagnostics with
`effect-tsgo tsrs` from `@effect/tsgo`. The `tsconfig` check step requires the strict floor whichever preset a host
extends, and with `Starship.effect()` it enforces all required Effect plugin rules for each workspace kind.

## oracle

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/oracle` | The oracle runtime for `*.oracle.test.ts` files: the `@tanstack/oracles` API (`oracleProperty`, `differs`, `pass`, `scheduleFrom`, and the rest), fast-check as `fc`, and `runOracleEffect`. |
| `@stacbuild/starship/oracle/route` | `oracleRoute`, `oracleRouteOf`, and `oracleFixedSeed` without Node built-ins, for modules that run in a browser or a native app. |
| `@stacbuild/starship/oracle/runner` | `runOracle` and `parseOracleArgs`: the gap check behind `starship oracle`. |
| `@stacbuild/starship/oracle/lock` | `checkOracleLock`, `writeOracleLock`, and `extractOracleLaws`: the law lock behind `starship check`, `starship oracle lock`, and `starship laws`. Each record `extractOracleLaws` returns carries the law's `file`, `line`, static `owns` list, and `bodyHash`. A `checkOracleLock` result lists the laws whose body changed and whose text did not in `bodyDrift`. `wordDiff` and `wordHunks` mark changed words, and `ORACLE_LAWS_DIFF_COMMAND` names the review command a lock diff points at. |
| `@stacbuild/starship/oracle/lint` | `createOracleJsPlugin`, `ORACLE_RULES`, and `ORACLE_RULE_META`. `starship lint` loads the plugin automatically when `Starship.oracle()` is in `packs`. |
| `@stacbuild/starship/oracle/plugin` | The oracle Oxlint JS plugin module that `createOracleJsPlugin` points at, including `oracle/law-readability`, `oracle/no-readme-authority`, `oracle/no-declaration-only-law`, `oracle/no-redundant-callee-law`, and `oracle/no-sibling-law-sprawl`. |
| `@stacbuild/starship/oracle/files` | The test-file grammar from `core` that the runner and the oracle lint rules share: the globs, `TEST_KINDS`, `testKindOf`, the classifiers, `isSourceFile`, `isDeclarationFile`, and `SOURCE_EXTENSIONS`. |
| `@stacbuild/starship/oracle/engine/compile`, `/main`, `/package`, `/worker`, `/owners`, `/framework`, `/vitest`, `/static-ownership` | The files `starship oracle` compiles [the Bun engine](cli.md#the-bun-engine) from, and the program that `starship oracle --ownership-only` runs. They are subpaths so that Starship finds its own files, and they have no types. Do not import them. |

The package holds its own patched copy of `@tanstack/oracles`, so a repository installs neither that
package nor Vitest. Only `@stacbuild/starship/oracle`, `@stacbuild/starship/oracle/route`, and
`starship oracle` load it. Oracle files import it only through `@stacbuild/starship/oracle`
(`oracle/no-direct-tanstack`).

## context

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/context` | `checkContext` (required files, the Markdown files a repository may hold, root terms a package glossary redefines, line caps of 150, 100, and 300, live relative links in the context files, `README.md`, and `docs/**/*.md`, and a `GLOSSARY.md` and map row for every `domain` and stateful `vendor`), `checkProse` (em-dashes in every text file git lists and the mechanical prose tells in markdown), `CONTEXT_RULE_META`, which holds `starship/allowed-markdown` and `starship/glossary-redefinition`, and `PROSE_RULE_META`, which holds `starship/no-em-dash` and the markdown prose rules. |

## sunset

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/sunset` | The `sunsets.yaml` Effect Schema (`OwnershipWaiver` included) and `sunsetsJsonSchema`, `checkSunsets`, `evaluateSunsets`, the lint helpers `sunsetImportWaivers`, `quarantinedPaths`, and `sunsetLintOverrides` that `starship lint` wires into `toOxlintConfig`, `groupLintOverrides`, which merges overrides that waive the same rules, `sunsetPathMatcher(root, pattern)`, which matches a file against a ledger path, and `sunsetOwnershipWaivers`, the `waiveOwnership` paths of every entry, which `starship oracle` leaves out of strict ownership. |

## papercut

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/papercut` | The `papercuts.yaml` Effect Schema and `papercutsJsonSchema`, `checkPapercuts` (schema and unique ids; entries older than 30 days warn), and `triagePapercuts`, which groups entries by `area`. |

## testing

The harness for contract tests on `bun test`. [Test Effect code with bun test](../guides/test-with-bun.md)
shows how to use it.

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/testing` | `it.effect(name, body, options?)`: an Effect test on `bun:test` with a `TestClock`, a `TestConsole`, and a `Scope`. A timeout interrupts the test's fiber and runs its finalizers. It loads no PostgreSQL code. |
| `@stacbuild/starship/testing/guard` | The real-time guard, a module for `bun test --preload` that `starship-test` loads. A test fails when the timers that fired while it ran asked for more than 100 ms in all. It exports nothing. |
| `@stacbuild/starship/testing/postgres` | `database(template?)` and `template(name, setup, { key }?)`: a database per test, copied from a template that is set up once, with `templateName` and `TestPostgresError`. They need a run of `starship-test --postgres`. For tools that use the same server: `ensureServer`, `stopServer`, `serverFolder`, `findPostgres`, `serverVersion`, `connectTo`, `urlOf`, `beginRun`, and the environment variable names `SERVER_ENV`, `RUN_ENV`, and `FOLDER_ENV`. It uses Bun's `SQL` client and the installed PostgreSQL programs, and no npm package. |

## cli

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/cli` | Command entrypoints and helpers: `runCheckCommand` (full async `starship check` including `typecheck`, `format`, `lint`, and `oracle`), `runNextCommand` (`starship next`, with injectable type, format, lint, and oracle runs through `NextCommandDeps`, `TypecheckRun`, `FormatRun`, and `NextRun`), `runTypecheck`, `checkTypes`, `checkFormat`, `runLint`, `runOracleCommand`, the synchronous subset (`runCli`, `runCheck`, `runFastCheck`, `runDag`, `runExplain`, `runInit`, `runOracleLock`, `runLaws`, `runSchemas`, `runPapercutTriage`), plus `parseLawsArgs` and `LAWS_USAGE` for `starship laws`, `checkSetup`, `SETUP_RULE_META`, `TYPECHECK_RULE_META`, `FORMAT_RULE_META`, `generateLintConfig`, `parseCheckArgs`, `CHECK_STEPS`, `FAST_CHECK_STEPS` (all but `oracle`), `SYNC_CHECK_STEPS` (the steps `runCheck` runs), `enabledCheckSteps`, `ruleSources`, and `starshipVersion`. |
| `@stacbuild/starship/package.json` | The package manifest. Starship resolves its own skills, templates, schemas, and version through it. |
