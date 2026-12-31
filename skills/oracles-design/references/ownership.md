# Choose what an oracle owns

Read this before you write an `owns` list, and when `starship oracle` reports an
unowned mutant or a gap in code you did not mean to own (step 6).

Put the owned code on the property's `owns` list. An entry is
a file (`src/x.ts`) or one function and its static call tree
(`src/x.ts#run`, `src/x.ts#Class.method`). Own only what the laws cover. The
gap check judges only owned code. `starship oracle` mutates every production
file under `src/` and every file the `owns` entries name, so the owned call
tree is mutated across files, and code no oracle owns is reported as
unowned (a warning, or a failure under `--strict-ownership`, in every
`shared`, `domain`, and `vendor` package, or in a `platform` or
`tooling` package a `Starship.oracle({ strict })` rule selects).

- In a strict package, every function outside excluded paths needs an owner.
  For `domain` and `vendor` packages, Starship automatically excludes only
  `src/repo/**` and `src/http/**` adapters that pass both I/O walls (Lock B1
  and Lock B2), and `*.page-script.{ts,mts,cts}` files under `src/http/**`. In
  a `vendor` package it also excludes `src/parsers/**` with
  `vendor: { parsers: true }` and `src/drivers/**`, page scripts included,
  with `vendor: { drivers: true }`. In a `domain` it excludes `src/reads/**` with
  `domain: { reads: true }`, and in a `shared` package only `src/schemas/**` with
  `shared: { schemas: true }`. Put a decision
  the law needs in a pure core module and own it there. Never move it into an
  excluded directory or a page script, and never widen `exclude` or
  `waiveOwnership` to close an unowned finding.
- Keep pure decision logic in a core module and thin I/O adapters within the
  adapter branch caps (`starship/adapter-branches`; `starship/thin-shell`
  covers `service` and `ui` workspaces, which hold no oracle tests). Own the core with laws about its decisions.
  Never mint a plumbing law, such as one about an `Effect.all` concurrency
  option, to kill a shell mutant: move the decision into the core instead.
- An oracle opens no database, PGlite and SQLite included
  (`starship/oracle-purity`), and `owns` never names `src/repo/**` or
  `src/http/**` in a `domain` or `vendor` package, nor a turned-on
  `src/reads/**` in a `domain`, `src/schemas/**` in a `shared` package, or
  `src/parsers/**` or `src/drivers/**` in a `vendor`. Contract tests check
  those files. Provide an in-memory Layer for each port the core declares. SQL,
  triggers, and row security belong in a contract test under `src/repo/`.
- A method of an object that a function returns (`createEmitter().emit`) has
  no name of its own. Own it through the enclosing function
  (`src/index.ts#createEmitter`), which also brings in the sibling methods:
  cover them, or report their gaps as outside this oracle's scope.
- The tree follows what the TypeScript checker resolves. A call whose target
  is typed only by an interface or a type parameter reaches no function
  body, so it is not followed. If the law depends on that method, own the
  implementation too.
- An unnamed default export is named `default` (`index.ts#default`). A named
  one keeps its name. `exports.name = fn` is named `name`.
- Module-level data (`const UNIT_MS = {...}`) is its own unit, named by its
  variable. An owned function that reads it owns it, and what its
  initializer refers to. An entry can also name it (`src/index.ts#UNIT_MS`).
  Methods defined inside an object literal are units of their own: a static
  property read owns only that method, while indexing the object
  dynamically, passing it whole, or spreading it brings every function in
  its initializer into the caller's tree. A destructured declaration is not
  a unit: if a law depends on one, own the whole file.
- When an entry pulls in another contract, write that contract's own oracle,
  or report its gaps as outside this oracle's scope.
- Owned code with no behavior anyone observes is possible dead code:
  investigate it as step 8 says.
- Several oracles may own the same function. A mutant counts as killed when
  any of its owners kills it.
- Never mint a law for helpers that another law's owned code already calls,
  in the same file or in a module it imports by relative path: owning
  `settle` already mutates the `retryDelaySeconds` and `isLastTry` it calls,
  so separate `retry-delay` and `last-try` laws repeat `settle`. State the
  helper's promise in the caller's law instead (lint
  `oracle/no-redundant-callee-law`). The same lint flags a law that owns a
  whole internal file when exactly one other law reaches every function in it
  and `package.json` `exports` names no part of the file, directly or through
  a re-export.
- A whole-file entry (`src/admin.ts`) owns that file's functions and not the
  functions they call in other files. List those too:
  `owns: ["src/admin.ts", "src/admin-rules.ts"]`.
- A module that several workflows share, such as a glob matcher, may keep one
  law of its own when that law owns the whole file (`src/glob.ts`) and two or
  more other laws reach it, or the package exports it.
- Own no pure declaration. Event constants, constants that combine constants of
  other files (`{ bg: PALETTE.bg }`), a `Schema.Struct` without checks,
  an Effect `Config` without a function, and static `Layer` wiring need no owner in a strict package, and
  `oracle/no-declaration-only-law` rejects a law that owns nothing else.
  Static wiring means `Layer.mergeAll`, `Layer.merge`, `Layer.provide`, or
  `Layer.provideMerge`, alone or in a `.pipe(...)`, over named Layers
  (`DbLive`, `Mail.Live`) and each other. A `Config` may use constructors
  (`Config.Redacted("KEY")`), `withDefault`, `option`, `nested`, `all`, and
  `schema`. `Config.map`, `mapOrFail`, and `orElse` run a function, so they need
  an owner. A custom factory such as
  `event<T>()("name")` does need an owner: replace it with
  `Schema.TaggedStruct` or `Schema.Struct`.
- Group cohesive promises into one law (lint `oracle/no-sibling-law-sprawl`).
  Laws in one file that share an `owns` list and a driver must stay at 3 or
  fewer, and two of them whose statements total at most 1550 characters are
  one law. The same 1550-character limit applies to a law whose owned code
  other laws of the package already own, when its files total at most 200
  non-blank lines, and to two laws that own different functions of one same
  file of at most 200 non-blank lines. Laws whose owned files total at most 70
  non-blank lines each must stay at 2. In a `shared` package that limit counts
  only laws that name the same feature. Laws of different features are never
  compared.
- List a file in `owns` only when the law kills a mutant there. `starship
  oracle` fails an entry that earns none (`free-rider owns`), and
  `oracle/no-declaration-only-law` fails an entry that holds only declarations.

An oracle file registers its tests only through `oracleProperty`, or through a
project helper that forwards a literal `owns` list to it. Import every part of
the oracle runtime from `@stacbuild/starship/oracle`. Its options are typed by
`OraclePropertyOptions`, exported there; read the type before you use an
option you have not used before.
