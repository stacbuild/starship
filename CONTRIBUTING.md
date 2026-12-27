# Contributing to Starship

Thanks for helping. Starship checks other repositories, so every change here holds itself to the
same rules: `bun run check` must pass, and the repository checks itself with its own
`starship.config.ts`.

## Before you open a pull request

- For a bug, open an issue with the bug report form first unless the fix is small and obvious.
- For a new rule, pack option, or command, open a rule or feature request and wait for a
  maintainer to agree on the failure mode and the rule id before you write code.
- Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## Set up

You need Bun 1.5.0, the version `packageManager` pins. Read [AGENTS.md](AGENTS.md) for the commands
and conventions, and [CONTEXT-MAP.md](CONTEXT-MAP.md) for the module graph.

```sh
bun install
bun run check
```

`bun run check` runs the same steps as CI: `starship check --fast` (types, Effect diagnostics,
format, lint, and the repository checks), tests, oracles, build, the action bundle check, and the
rules reference check. Run `bun fmt` before each commit.

## Add or change a rule

1. Write the rule's `RuleMeta` beside its module's other rules: `id`, `why`, `ways` ranked
   `safe`, `care`, and `person`, and an `example` with a `finding` and its `fixed` form. The
   metadata is the documentation: `starship explain` and the rules reference print it.
2. Put the decision in a pure function. Policy evaluators live in `src/core`, where self-oracles
   own every function under strict ownership; add or change the law in the matching
   `*.oracle.test.ts` file. Lint plumbing gets `bun:test` unit tests in `*.test.ts`.
3. Run `bun run docs:rules` to regenerate `docs/reference/rules.md`, and
   `bun run starship explain <rule-id>` to read the result.
4. Update the docs pages and skills that name the rule.

Never edit `oracles.lock` by hand. When your change adds or changes a law, `bun run starship:check`
prints the law diff: paste it into the pull request description. After a maintainer approves it,
you or your agent runs `bun run starship oracle lock` and commits the lock with the oracle change.

## Pull requests and releases

- Title each pull request as a Conventional Commit: `feat:`, `fix:`, `docs:`, `chore:`, or
  `ci:`, with `!` after the type for a breaking change. The squash-merge title becomes the commit
  on `main`.
- Release Please reads those titles, opens the release pull request, and writes `CHANGELOG.md`
  and the version. Never edit either by hand. It works as a GitHub App, so the checks on its pull
  request start without a maintainer's approval.
- Keep each pull request to one change, and say in the description how you verified it.
- Follow the `writing` skill in docs and descriptions: lead with the answer, plain verbs, exact
  names, and no em-dashes. `starship check` enforces the mechanical prose rules.

## AI-assisted contributions

AI tools are welcome for writing code, provided you understand and own every line you submit. You
answer review questions about it, and a maintainer may close a pull request whose author cannot.

Write pull request descriptions, issue reports, and review comments in your own words. Generated
summaries tend to restate the diff and miss what a reviewer needs: why the change exists, what
you checked, and what you are unsure about.
