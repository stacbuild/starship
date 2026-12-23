# Exports reference

`@stacbuild/starship` publishes 38 subpath exports and two binaries. Each module lives in
`src/<module>/` and ships as bundled JavaScript with `.d.ts` types. `core` imports no other
module; `dag`, `lint`, and `context` import only `core`; `tsconfig` imports `core` and `dag`;
`deadcode` imports `core`, `dag`, and `tsconfig`; `oracle` imports only `core`, for the test-file
grammar and the placement matrix; `effect`, `papercut`, and `sunset` import no other module.
`effect` and `oracle` receive the workspace table as plain JSON rule options. Only `cli` composes
the modules.

| Binary | Runs |
| :--- | :--- |
| `starship` | The CLI: see the [CLI reference](cli.md). |
| `starship-lint` | The lint runner alone, with the same arguments as `starship lint`. |

## core

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship` | The same module as `/core`, so `starship.config.ts` imports `Starship` from the package root. |
| `@stacbuild/starship/core` | The `starship.config.ts` Effect Schema and the `Starship` builders (`Starship.ioWalls` and `Starship.e2e` included), the seven kinds with `STRICT_KINDS` and `SHELL_KINDS`, the packs (`IoWallsPack`, `AdapterBudget`, `E2ePack`, `E2eCoverageConfig`, and the rest) and `packLayers`, `compilePolicy`, the dependency, import, zone, shadowed-zone, allowed-path, workspace, tsconfig-floor, and strict-ownership evaluators, the package and module patterns (`PackagePattern`, `matchPackagePattern`, `ModulePattern`, `matchModulePattern`, `exportTargets`), the test-file grammar (below), and `RuleMeta` with its Oxlint and CLI formatters. It imports no Bun or Node API. |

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
| `evaluateTestPlacement` | The placement matrix behind `oracle/require-oracle-tests`: given a workspace kind, a package-relative file, its `ui.serverPaths`, and whether the workspace is an E2E workspace, it returns `{ allowed: true }` or the reason and detail of the finding (`TestPlacement`, `TestPlacementInput`, `TestPlacementReason`). |

`starship next` decides through pure functions in `src/core/objective.ts` and
`src/core/ladder.ts`, which `/core` exports, so the order it applies is owned by oracle laws:

| Export | Purpose |
| :--- | :--- |
| `Objective` | The Effect Schema tagged union of the five objectives: `Setup`, `HumanGate`, `Cluster`, `Rung`, and `Done`. Build one with `Objective.cases.<Tag>.make` and branch with `Objective.match`. |
| `NextReport`, `NextError`, `NextOutput` | The `starship next --json` report (version, status, objective, remaining clusters and findings, rung states, and evaluated and skipped steps), its error shape, and their union. Decode stdout with `Schema.decodeUnknownSync(Schema.fromJsonString(NextOutput))`. |
| `PyramidLayer`, `FixClass`, `NextStep`, `SetupBlocks`, `NEXT_RULES` | The ranking vocabulary: layers `inputs`, `architecture`, `static`, `specs`, and `context`; fix classes `blocking`, `structural`, `local`, and `cosmetic`; the check steps; and the rule ids `next` gives findings that have no rule of their own, such as `starship/lint-run` and `oracle/failure`. |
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
| `@stacbuild/starship/lint` | `toOxlintConfig`, `createStarshipOxlintConfig`, the plugin names, rule metadata, config relocation and caching helpers (`relocateOxlintConfig`, `relocateOverrideGlob`, `rewriteArgsForRoot`, `escapeGlobPath`, `decodeOxlintRules`, `decodeOxlintOverrides`, `LINT_VALUE_FLAGS`, `writeLintConfigCache`, `pruneLintConfigCache`), the runner functions, and `evaluateAdapterLocks` with `DEFAULT_ADAPTER_MAX_BRANCHES` (6) and `DEFAULT_ADAPTER_MAX_FILE_BRANCHES` (12): it parses one file and reports whether it is a `src/repo` or `src/http` adapter and whether it passes Lock B1 and Lock B2, the predicate `starship oracle` uses to leave passing adapters out of strict ownership. `branchSites` lists a function's branch points by line and kind, counted as Lock B2 counts them; `kindMove` and `withKindMove` give the `[care]` move for a `kind-matrix`, `domain-vendor-isolation`, or `tooling-no-prod-import` finding's exact pair of kinds. `decodeLintReport` decodes the JSON report `bun lint --format=json` writes (`LintReport`, `LintDiagnostic`), and `ruleIdOf` names a diagnostic's rule id: the `starship explain` pointer in its message when there is one, else its code (`eslint(no-debugger)` is `no-debugger`, `typescript(no-explicit-any)` is `typescript/no-explicit-any`). |
| `@stacbuild/starship/lint/config` | `toOxlintConfig`, `createStarshipOxlintConfig`, and the plugin name constants, without the runner and rule metadata that `/lint` adds. |
| `@stacbuild/starship/lint/plugin` | The Starship Oxlint JS plugin module: `boundary-imports`, `import-zone`, `allowed-paths`, `no-prose-comments`, the test-integrity rules, the anti-tautology rules (`no-test-doubles`, `no-snapshot-tests`, `no-dom-render-tests`), `contract-boundary`, `no-test-imports`, `no-quarantined-imports`, `validator-not-function`, `external-imports`, `no-ambient-env`, `no-junk-drawer-files`, `file-size`, `thin-shell`, `no-pure-modules-in-shell`, the I/O walls (`io-imports`, `adapter-io`, `adapter-branches`), and the E2E rules (`e2e-no-retries`, `e2e-no-blind-sleeps`, `e2e-no-internal-imports`). `createStarshipOxlintConfig` registers it. The plugin no longer defines `no-em-dash`: the `prose` check step owns em-dashes, and `starship check` flags a config or sunset that still names the retired rule (`starship/retired-lint-rule`). |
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
| `@stacbuild/starship/deadcode` | `checkDeadCode`, the `deadcode` check step: it scans every tracked source file with `oxc-parser` (`scanModule`), resolves its imports, collects the entries (package exports, bins, scripts, configs, tests, and files a tool loads by path), and reports `starship/dead-file` and `starship/unused-export` through `findDeadCode`. |

## effect

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/effect` | `createEffectJsPlugin`, `EFFECT_RULES`, and `EFFECT_RULE_META`. `starship lint` loads the plugin automatically when `Starship.effect()` is in `packs`. |
| `@stacbuild/starship/effect/plugin` | The Effect Oxlint JS plugin module that `createEffectJsPlugin` points at. |
| `@stacbuild/starship/effect/tsconfig.json` | The tsconfig an Effect host extends. It extends `tsconfig.base.json` and adds nothing. |
| `@stacbuild/starship/effect/tsconfig.base.json` | The strict options of `@stacbuild/starship/tsconfig.base.json` plus the `@effect/language-service` plugin that `effect-tsgo` reads, with `ignoreEffectSuggestionsInTscExitCode: false`. |

Each preset has two exports so the public name stays stable. Hosts extend `tsconfig.json`, so
Starship can change how it composes the options behind that name without a host editing its
`extends`. `tsconfig.base.json` holds the options; Starship's own root `tsconfig.json` extends
the Effect base directly, and a host may too. Run diagnostics with `effect-tsgo tsc --noEmit` from
`@effect/tsgo`. The `tsconfig` check step requires the strict floor whichever preset a host
extends, and with `Starship.effect()` it also requires the Effect plugin.

## oracle

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/oracle` | The oracle runtime for `*.oracle.test.ts` files: the `@tanstack/oracles` API (`oracleProperty`, `differs`, `pass`, `scheduleFrom`, `useOracleClock`, and the rest), fast-check as `fc`, and `runOracleEffect`. |
| `@stacbuild/starship/oracle/route` | `oracleRoute`, `oracleRouteOf`, and `oracleFixedSeed` without Node built-ins, for modules that run in a browser or a native app. |
| `@stacbuild/starship/oracle/vitest` | `createOracleVitestConfig` and `renderOracleVitestConfig`, for a custom `--config` that adds setup files. |
| `@stacbuild/starship/oracle/runner` | `runOracle` and `parseOracleArgs`: the gap check behind `starship oracle`. |
| `@stacbuild/starship/oracle/lock` | `checkOracleLock`, `writeOracleLock`, and `extractOracleLaws`: the law lock behind `starship check`, `starship oracle lock`, and `starship laws`. Each record `extractOracleLaws` returns carries the law's `file`, `line`, and static `owns` list. `wordDiff` and `wordHunks` mark changed words, and `ORACLE_LAWS_DIFF_COMMAND` names the review command a lock diff points at. |
| `@stacbuild/starship/oracle/lint` | `createOracleJsPlugin`, `ORACLE_RULES`, and `ORACLE_RULE_META`. `starship lint` loads the plugin automatically when `Starship.oracle()` is in `packs`. |
| `@stacbuild/starship/oracle/plugin` | The oracle Oxlint JS plugin module that `createOracleJsPlugin` points at, including `oracle/law-readability`, `oracle/no-redundant-callee-law`, and `oracle/no-sibling-law-sprawl`. |
| `@stacbuild/starship/oracle/files` | The test-file grammar from `core` that the runner and the oracle lint rules share: the globs, `TEST_KINDS`, `testKindOf`, the classifiers, `isSourceFile`, `isDeclarationFile`, and `SOURCE_EXTENSIONS`. |
| `@stacbuild/starship/oracle/node-path-hook` | The Node module resolution hook that lets `starship oracle` load the Vitest and fast-check installed beside Starship in a package that declares neither, and keeps the Linux kernel version out of the evidence key. It needs Node 22.15.0 or later. |
| `@stacbuild/starship/oracle/engine/compile`, `/main`, `/package`, `/worker`, `/owners`, `/framework`, `/vitest` | The files `starship oracle` compiles [the Bun engine](cli.md#the-bun-engine) from. They are subpaths so that Starship finds its own files, and they have no types. Do not import them. |

`@tanstack/oracles`, Vitest, fast-check, and esbuild are optional peer dependencies of
`@stacbuild/starship`: a repository that turns on `Starship.oracle()` installs them beside
Starship, and every other repository skips them. Only `@stacbuild/starship/oracle`,
`@stacbuild/starship/oracle/route`, and `starship oracle` load them; `starship check`, `lint`,
`dag`, `explain`, and `init` run without them. When one is missing and the config declares
`Starship.oracle()` or a package holds an oracle file, `starship oracle` exits 2 and prints the
`bun add` command that installs all four. `starship next` returns the same command, as a `Setup`
objective or as the `install` line of the `oracle` rung. Oracle files import them only through
`@stacbuild/starship/oracle` (`oracle/no-direct-tanstack`).

## context

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/context` | `checkContext` (required files, line caps of 150, 100, and 300, live relative links in the context files, `README.md`, and `docs/**/*.md`, and a `CONTEXT.md` and map row for every `domain` and stateful `vendor`), `checkProse` (em-dashes in every text file git lists and the mechanical prose tells in markdown), and `PROSE_RULE_META`, which holds `starship/no-em-dash` and the markdown prose rules. |

## sunset

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/sunset` | The `sunsets.yaml` Effect Schema (`OwnershipWaiver` included) and `sunsetsJsonSchema`, `checkSunsets`, `evaluateSunsets`, the lint helpers `sunsetImportWaivers`, `quarantinedPaths`, and `sunsetLintOverrides` that `starship lint` wires into `toOxlintConfig`, and `sunsetOwnershipWaivers`, the `waiveOwnership` paths of every entry, which `starship oracle` leaves out of strict ownership. |

## papercut

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/papercut` | The `papercuts.yaml` Effect Schema and `papercutsJsonSchema`, `checkPapercuts` (schema and unique ids; entries older than 30 days warn), and `triagePapercuts`, which groups entries by `area`. |

## cli

| Export | Purpose |
| :--- | :--- |
| `@stacbuild/starship/cli` | Command entrypoints and helpers: `runCheckCommand` (full async `starship check` including `lint` and `oracle`), `runNextCommand` (`starship next`, with injectable lint and oracle runs through `NextCommandDeps` and `NextRun`), `runLint`, `runOracleCommand`, the synchronous subset (`runCli`, `runCheck`, `runFastCheck`, `runDag`, `runExplain`, `runInit`, `runOracleLock`, `runLaws`, `runSchemas`, `runPapercutTriage`), plus `parseLawsArgs` and `LAWS_USAGE` for `starship laws`, `checkSetup`, `SETUP_RULE_META`, `generateLintConfig`, `parseCheckArgs`, `CHECK_STEPS`, `FAST_CHECK_STEPS`, `enabledCheckSteps`, `ruleSources`, and `starshipVersion`. |
| `@stacbuild/starship/package.json` | The package manifest. Starship resolves its own skills, templates, schemas, and version through it. |
