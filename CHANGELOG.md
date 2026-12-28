# Changelog

## [0.10.4](https://github.com/stacbuild/starship/compare/starship-v0.10.3...starship-v0.10.4) (2026-12-28)


### Bug Fixes

* **lint:** resolve tsconfig paths aliases and # imports in file-resolving rules ([#186](https://github.com/stacbuild/starship/issues/186)) ([90fca09](https://github.com/stacbuild/starship/commit/90fca09cfc18983cd7eb28c71cea4fdba8959eab))

## [0.10.3](https://github.com/stacbuild/starship/compare/starship-v0.10.2...starship-v0.10.3) (2026-12-28)


### Features

* **cli:** add --summary grouped output to starship check and starship lint ([#180](https://github.com/stacbuild/starship/issues/180)) ([40cf24e](https://github.com/stacbuild/starship/commit/40cf24e4638f9dbdc50410bbc3a874e1da21ea7d))
* **lint:** ban database re-exports and keep re-exporting packages inside Lock A ([#178](https://github.com/stacbuild/starship/issues/178)) ([b4362c5](https://github.com/stacbuild/starship/commit/b4362c5af48c86bb9f6fc190d58642ec8aa5f4c8))
* **ui:** support shared UI component libraries via ui: { library: true } ([#184](https://github.com/stacbuild/starship/issues/184)) ([2b3eafc](https://github.com/stacbuild/starship/commit/2b3eafc92471f58e2d1fc4ee48b116a99b794534))


### Bug Fixes

* **deadcode:** ask to rename misnamed test files instead of deleting them ([#183](https://github.com/stacbuild/starship/issues/183)) ([cb3819c](https://github.com/stacbuild/starship/commit/cb3819c557d4ea21b8074b969894f8c0b1e5bfd1))
* **lint:** ignore agent skills, routeTree.gen.ts, and worker-configuration.d.ts by default ([#176](https://github.com/stacbuild/starship/issues/176)) ([3f23465](https://github.com/stacbuild/starship/commit/3f234656e602aafedbd35e0da14faefe49beb8ba))
* **setup:** only flag stale Oxlint configs while Starship lint is on, and respect sunset waivers ([#179](https://github.com/stacbuild/starship/issues/179)) ([f839a46](https://github.com/stacbuild/starship/commit/f839a46427bb6ee5033a56749a27818ce0ffa3f1))
* **testing:** ban Vitest imports and drop the leftover vitest lint rules ([#172](https://github.com/stacbuild/starship/issues/172)) ([eb40c0d](https://github.com/stacbuild/starship/commit/eb40c0d14bc5a9eac858a1c818a93eb669c0e83c))

## [0.10.2](https://github.com/stacbuild/starship/compare/starship-v0.10.1...starship-v0.10.2) (2026-12-28)


### Features

* **cli:** add check --since and flag oracle bodies that change without a law-text diff ([#165](https://github.com/stacbuild/starship/issues/165)) ([616a541](https://github.com/stacbuild/starship/commit/616a541c077ba0d2c883b4e7991d58f7c09a1c92))
* **lint:** runtime targets for shared and ui workspaces, native mobile coverage ([#167](https://github.com/stacbuild/starship/issues/167)) ([9e6028b](https://github.com/stacbuild/starship/commit/9e6028bdda60f7454e8c7c204776b595e674b4b6))
* **oracle:** report timings and name changed inputs on fresh runners ([#166](https://github.com/stacbuild/starship/issues/166)) ([8800797](https://github.com/stacbuild/starship/commit/8800797f45c040ca1020cffbfa1f5c90d899f01d))


### Bug Fixes

* **e2e:** match API coverage by HTTP method and scan imported helpers ([#163](https://github.com/stacbuild/starship/issues/163)) ([07c8a57](https://github.com/stacbuild/starship/commit/07c8a5723c90cf1c2e723ba677c02c38ec09a771))
* **tsconfig:** skip node_modules in file discovery whatever .gitignore lists ([#162](https://github.com/stacbuild/starship/issues/162)) ([f54bad6](https://github.com/stacbuild/starship/commit/f54bad674a57a3bbc4befa4b65d234d5c4c8cef3))

## [0.10.1](https://github.com/stacbuild/starship/compare/starship-v0.10.0...starship-v0.10.1) (2026-12-27)


### Features

* **laws:** human-readable terminal and HTML law diffs for oracles.lock review ([#158](https://github.com/stacbuild/starship/issues/158)) ([9d13962](https://github.com/stacbuild/starship/commit/9d1396292c1a6523058410b208f5bdeb6d34f6d2))
* **oracle:** add fast static ownership check and per-subpath exports cache keying ([#161](https://github.com/stacbuild/starship/issues/161)) ([155db19](https://github.com/stacbuild/starship/commit/155db19996c0750f84e30c786705abe4fdeebfff))
* **testing:** ship @stacbuild/starship/testing Bun Effect harness with optional templated Postgres ([#159](https://github.com/stacbuild/starship/issues/159)) ([a0ad61a](https://github.com/stacbuild/starship/commit/a0ad61a6018d3f67127488c8b00dc47a207bcbb2))

## [0.10.0](https://github.com/stacbuild/starship/compare/starship-v0.9.1...starship-v0.10.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* **defaults:** tighten defaults, add framework bans, block self-barrel adapters, and raise JSX line cap ([#157](https://github.com/stacbuild/starship/issues/157))
* **skills:** single-gate law approval, committed skill files, and slim oracles-design ([#155](https://github.com/stacbuild/starship/issues/155))

### Features

* **cli:** fail fast before oracles, add subcommand help, lint summary, and E2E/context warnings ([#153](https://github.com/stacbuild/starship/issues/153)) ([150687a](https://github.com/stacbuild/starship/commit/150687a384950890b8f3e0ec858499c0dc99a237))
* **defaults:** tighten defaults, add framework bans, block self-barrel adapters, and raise JSX line cap ([#157](https://github.com/stacbuild/starship/issues/157)) ([828fee7](https://github.com/stacbuild/starship/commit/828fee7478468d2bb6fabf4a915722a796872041))
* **skills:** single-gate law approval, committed skill files, and slim oracles-design ([#155](https://github.com/stacbuild/starship/issues/155)) ([ee9eeb2](https://github.com/stacbuild/starship/commit/ee9eeb2e5ec539853549809e7f653090038b66a5))


### Bug Fixes

* **oracle:** fix workBudget false kills, indeterminate labels, ownership hints, and strict oracle packages ([#156](https://github.com/stacbuild/starship/issues/156)) ([60ac69a](https://github.com/stacbuild/starship/commit/60ac69ae4044dee3aa8c6a4c0fcc2d2d69c9d861))

## [0.9.1](https://github.com/stacbuild/starship/compare/starship-v0.9.0...starship-v0.9.1) (2026-12-27)


### Bug Fixes

* **oracle:** skip unrelated oracle baselines on --source and --only ([#140](https://github.com/stacbuild/starship/issues/140)) ([2332b2c](https://github.com/stacbuild/starship/commit/2332b2cfbc62d3fe25b1956c3502dce4fc02e9cf))

## [0.9.0](https://github.com/stacbuild/starship/compare/starship-v0.8.0...starship-v0.9.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* **lint:** keep adapters out of the core and databases out of oracles ([#137](https://github.com/stacbuild/starship/issues/137))

### Features

* **lint:** keep adapters out of the core and databases out of oracles ([#137](https://github.com/stacbuild/starship/issues/137)) ([56d2572](https://github.com/stacbuild/starship/commit/56d257258ac1761643619b441b814e955b4b7583))

## [0.8.0](https://github.com/stacbuild/starship/compare/starship-v0.7.1...starship-v0.8.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* **oracle:** replace --recheck, cancel active workers, and restore JSC JIT ([#129](https://github.com/stacbuild/starship/issues/129))

### Features

* **oracle:** replace --recheck, cancel active workers, and restore JSC JIT ([#129](https://github.com/stacbuild/starship/issues/129)) ([8e95590](https://github.com/stacbuild/starship/commit/8e95590ab88d9324bf1fecafb828c45004469862))

## [0.7.1](https://github.com/stacbuild/starship/compare/starship-v0.7.0...starship-v0.7.1) (2026-12-26)


### Bug Fixes

* **oracle:** key oracle cache on per-package resolved dependencies ([#124](https://github.com/stacbuild/starship/issues/124)) ([02ecd12](https://github.com/stacbuild/starship/commit/02ecd12778423f53fa08e841e52318e7c6f3b6d9)), refs [#116](https://github.com/stacbuild/starship/issues/116)

## [0.7.0](https://github.com/stacbuild/starship/compare/starship-v0.6.2...starship-v0.7.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* **e2e:** Playwright support is removed from `Starship.e2e()` in favor of `e2e` (`@e2e-dev/web`), the `e2e` ladder rung now activates for repositories with `service` or `ui` workspaces unless explicitly disabled via `Starship.e2e({ disabled: true, why })`, and `thinShell.checkUiBrowserPureModules` now defaults to `true`.

### Features

* **e2e:** standardize on e2e, enforce Effect stdlib and crypto, and ship [#87](https://github.com/stacbuild/starship/issues/87)-[#99](https://github.com/stacbuild/starship/issues/99) ([#106](https://github.com/stacbuild/starship/issues/106)) ([af03693](https://github.com/stacbuild/starship/commit/af03693335ceb81e182b1df2ede5d794640696b4))

## [0.6.2](https://github.com/stacbuild/starship/compare/starship-v0.6.1...starship-v0.6.2) (2026-12-24)


### Bug Fixes

* **oracle:** support return yield* refusals, Effect.fn ownership, and static law lint ([#103](https://github.com/stacbuild/starship/issues/103)) ([15d8e87](https://github.com/stacbuild/starship/commit/15d8e87dbbd6827618bc2b3badcc68206cb201ec))

## [0.6.1](https://github.com/stacbuild/starship/compare/starship-v0.6.0...starship-v0.6.1) (2026-12-24)


### Bug Fixes

* **oracle:** find CI's results in Depot Cache from a local machine ([#84](https://github.com/stacbuild/starship/issues/84)) ([ffa1167](https://github.com/stacbuild/starship/commit/ffa116794f337e936284575bd1c5e08e06769c9a))

## [0.6.0](https://github.com/stacbuild/starship/compare/starship-v0.5.0...starship-v0.6.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **check:** check types and format in starship check ([#80](https://github.com/stacbuild/starship/issues/80))

### Features

* **check:** check types and format in starship check ([#80](https://github.com/stacbuild/starship/issues/80)) ([7e064fb](https://github.com/stacbuild/starship/commit/7e064fb3ed173fc1bf8687f77b6fcbbf56975e21))
* **oracle:** share oracle results between worktrees, CI, and laptops ([#79](https://github.com/stacbuild/starship/issues/79)) ([ae697b5](https://github.com/stacbuild/starship/commit/ae697b52d408080621ddfd2af9e77c02257464e2))


### Bug Fixes

* **oracle:** build a stale engine again only once ([#83](https://github.com/stacbuild/starship/issues/83)) ([765181d](https://github.com/stacbuild/starship/commit/765181dfc170568d15dc06bbbaa44979fc12fac0))

## [0.5.0](https://github.com/stacbuild/starship/compare/starship-v0.4.0...starship-v0.5.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **oracle:** run every check on Bun, without Node or Vitest ([#77](https://github.com/stacbuild/starship/issues/77))

### Features

* **oracle:** run every check on Bun, without Node or Vitest ([#77](https://github.com/stacbuild/starship/issues/77)) ([e5ad06d](https://github.com/stacbuild/starship/commit/e5ad06d190c348ae815aa5fcb5f3a5e1f0febcc4))

## [0.4.0](https://github.com/stacbuild/starship/compare/starship-v0.3.5...starship-v0.4.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **oracle:** judge realistic mistakes in Effect schemas ([#72](https://github.com/stacbuild/starship/issues/72))

### Features

* **oracle:** judge realistic mistakes in Effect schemas ([#72](https://github.com/stacbuild/starship/issues/72)) ([aa9da01](https://github.com/stacbuild/starship/commit/aa9da010758c352010ee9273db8ebe313ade1776))

## [0.3.5](https://github.com/stacbuild/starship/compare/starship-v0.3.4...starship-v0.3.5) (2026-12-23)


### Features

* **oracle:** run starship oracle on a cached single-workspace Bun engine ([#69](https://github.com/stacbuild/starship/issues/69)) ([b7a993c](https://github.com/stacbuild/starship/commit/b7a993c5191f80b96cc4bc0921d4be87af52ec80))

## [0.3.4](https://github.com/stacbuild/starship/compare/starship-v0.3.3...starship-v0.3.4) (2026-12-23)


### Bug Fixes

* **oracle:** reuse the evidence cache on every Linux kernel build ([#64](https://github.com/stacbuild/starship/issues/64)) ([fc5adc0](https://github.com/stacbuild/starship/commit/fc5adc0de7d3169ad9904f397d83ea08297a1d71))

## [0.3.3](https://github.com/stacbuild/starship/compare/starship-v0.3.2...starship-v0.3.3) (2026-12-22)


### Bug Fixes

* **oracle:** save the oracle cache on Depot CI ([#62](https://github.com/stacbuild/starship/issues/62)) ([308bb50](https://github.com/stacbuild/starship/commit/308bb505c214ba624d1b23b8f9654de1b774e603))

## [0.3.2](https://github.com/stacbuild/starship/compare/starship-v0.3.1...starship-v0.3.2) (2026-12-22)


### Features

* **oracle:** add the oracle cache step for TanStack Source ([#61](https://github.com/stacbuild/starship/issues/61)) ([c282b30](https://github.com/stacbuild/starship/commit/c282b300e04af6022761f3d964301cd32ff9a883))


### Bug Fixes

* **oracle:** reuse the evidence cache in CI with an oracle-cache action and @tanstack/oracles 0.0.8 ([#56](https://github.com/stacbuild/starship/issues/56)) ([27eba58](https://github.com/stacbuild/starship/commit/27eba5890801a647f45b75176f4f25daffc12c65))

## [0.3.1](https://github.com/stacbuild/starship/compare/starship-v0.3.0...starship-v0.3.1) (2026-12-22)


### Bug Fixes

* **oracle:** allow strict packages with zero oracle files when all modules are declarative ([#54](https://github.com/stacbuild/starship/issues/54)) ([b926cab](https://github.com/stacbuild/starship/commit/b926cab8bb95cdc8fe95ad8deacb8f7bef19e7a8))

## [0.3.0](https://github.com/stacbuild/starship/compare/starship-v0.2.1...starship-v0.3.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* split app kind into service and ui, upgrade thinShell, and ban pure modules in shells ([#52](https://github.com/stacbuild/starship/issues/52))

### Features

* preserve law newlines, add Option A readability lint, widen declarative Schema, and catch cross-file/sprawl laws ([#49](https://github.com/stacbuild/starship/issues/49)) ([d436e43](https://github.com/stacbuild/starship/commit/d436e4348f8d5b5cac712747d7de5f0953f478a0))
* split app kind into service and ui, upgrade thinShell, and ban pure modules in shells ([#52](https://github.com/stacbuild/starship/issues/52)) ([54619ba](https://github.com/stacbuild/starship/commit/54619ba4d1a84488976671457e0233f6bf1cb625))

## [0.2.1](https://github.com/stacbuild/starship/compare/starship-v0.2.0...starship-v0.2.1) (2026-12-22)


### Features

* starship laws CLI, platform/tooling contract boundaries, no-redundant-callee-law, and effect/http-api declarative support ([#45](https://github.com/stacbuild/starship/issues/45)) ([7373ae2](https://github.com/stacbuild/starship/commit/7373ae26a21da47c15e08310212065878397289c))


### Bug Fixes

* resolve multi-entry workspace dependencies from oracle-gaps bundles ([#47](https://github.com/stacbuild/starship/issues/47)) ([d357464](https://github.com/stacbuild/starship/commit/d357464419a520479245aca67e6acb6ef5c27ec5))

## [0.2.0](https://github.com/stacbuild/starship/compare/starship-v0.1.2...starship-v0.2.0) (2026-12-21)


### ⚠ BREAKING CHANGES

* three test kinds, two-way I/O walls, kind-derived strict ownership, and E2E pack ([#41](https://github.com/stacbuild/starship/issues/41))
* `starship/no-em-dash` is retired from lint (em-dash checking now runs in the `prose` check step via `Starship.prose({ exclude })`), `Starship.core()` now enables `tsconfig` and `deadCode`, and `starship check --only=context` no longer runs `prose` (pass `--only=context,prose`).

### Features

* decouple pyramid packs, add tsconfig/deadcode/prose checks, and package patterns ([#40](https://github.com/stacbuild/starship/issues/40)) ([286caef](https://github.com/stacbuild/starship/commit/286caef1cfbb13f230543283db0776bba6cfcfe9))
* single starship.config.ts, unified starship check, and setup self-check ([#39](https://github.com/stacbuild/starship/issues/39)) ([164fefd](https://github.com/stacbuild/starship/commit/164fefd71f277621c5654b3a6248126f66a060c4))
* starship next hillclimb loop ([#43](https://github.com/stacbuild/starship/issues/43)) ([3d06370](https://github.com/stacbuild/starship/commit/3d06370991e96c8b72f6545789b591d258e3b95f)), refs [#34](https://github.com/stacbuild/starship/issues/34)
* three test kinds, two-way I/O walls, kind-derived strict ownership, and E2E pack ([#41](https://github.com/stacbuild/starship/issues/41)) ([2c8aaef](https://github.com/stacbuild/starship/commit/2c8aaef78020154e520211a4a9abce8b9aed793e)), refs [#32](https://github.com/stacbuild/starship/issues/32)
* three-level refactoring steering ([#42](https://github.com/stacbuild/starship/issues/42)) ([d2241f0](https://github.com/stacbuild/starship/commit/d2241f02d56a53add851f4c89ea8036ae2c277ae)), refs [#33](https://github.com/stacbuild/starship/issues/33)


### Bug Fixes

* validate sunsets in lint, optional oracle peers, and CLI polish ([#28](https://github.com/stacbuild/starship/issues/28)) ([55fa8c7](https://github.com/stacbuild/starship/commit/55fa8c79bfe842c00cabd4981be483c10097f56e))

## [0.1.2](https://github.com/stacbuild/starship/compare/starship-v0.1.1...starship-v0.1.2) (2026-12-20)


### Features

* honor ledger packs, fix init first-run, add --version and rules reference ([#10](https://github.com/stacbuild/starship/issues/10)) ([8e3a86a](https://github.com/stacbuild/starship/commit/8e3a86a97b805db6fc0271a0a2386834b37e22a7))

## [0.1.1](https://github.com/stacbuild/starship/compare/starship-v0.1.0...starship-v0.1.1) (2026-12-19)


### Features

* preserve oracle evidence cache and parallelize CI ([#8](https://github.com/stacbuild/starship/issues/8)) ([7ae510c](https://github.com/stacbuild/starship/commit/7ae510cd293a39001996feeb4c18f37ad20d4221))

## 0.1.0 (2026-12-19)


### Features

* extract @stacbuild/starship as a standalone package ([8e1d7c6](https://github.com/stacbuild/starship/commit/8e1d7c6ac0e48022d02ccba60474c97d645a45da))
* upgrade to Bun 1.5 and emit typed npm dist ([#1](https://github.com/stacbuild/starship/issues/1)) ([c0beb0b](https://github.com/stacbuild/starship/commit/c0beb0b5270f3a57b9991fe30b79ca6b9a60a4eb))
