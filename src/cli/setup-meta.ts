import type { RuleMeta } from "../core/index.ts";

export const STALE_OXLINT_RULE = "starship/stale-oxlint-config";

export const SETUP_RULE_META = {
  "starship/bun-version": {
    id: "starship/bun-version",
    why: "Starship runs the bun check, bun fmt, and bun lint built into Bun 1.5.0 and later.",
    ways: [
      { safety: "safe", text: "Upgrade Bun to 1.5.0 or later with `bun upgrade`." },
      { safety: "person", text: "Pin `packageManager` and `engines.bun` to >= 1.5.0." },
    ],
    example: {
      finding: "Starship needs Bun 1.5.0 or later, and this is Bun 1.4.4",
      fixed: "Bun 1.5.0 active on PATH",
    },
  },
  "starship/stale-oxlint-config": {
    id: "starship/stale-oxlint-config",
    why: "Once starship.config.ts enables Starship.core(), Starship.lintBugs(), Starship.lintStyle(), or Starship.oxlint(), Starship compiles the Oxlint config from it, so standalone Oxlint configs drift and mislead editors.",
    ways: [
      {
        safety: "safe",
        text: "Move ignorePatterns, rules, overrides, and externalImports into starship.config.ts (Starship.oxlint / Starship.externalImports) and delete the standalone Oxlint config.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunsets.yaml entry while packages migrate one by one: list the configs in its paths, such as packages/*/.oxlintrc.json, and add waiveLint: [{ rule: starship/stale-oxlint-config, path: packages/*/.oxlintrc.json }]. The waiver needs Starship.sunsets() and stops when the entry expires.",
      },
    ],
    example: {
      finding: "stale Oxlint config oxlint.config.ts conflicts with starship.config.ts",
      fixed:
        "oxlint.config.ts deleted; settings moved to Starship.oxlint(...) in starship.config.ts",
    },
  },
  "starship/bunfig-lint": {
    id: "starship/bunfig-lint",
    why: "A [lint] section in bunfig.toml overrides Starship's generated Oxlint config without warning.",
    ways: [
      {
        safety: "safe",
        text: "Delete the [lint] section from bunfig.toml and configure lint through starship.config.ts.",
      },
    ],
    example: {
      finding:
        "bunfig.toml defines a [lint] section that overrides Starship's generated lint config",
      fixed: "[lint] removed from bunfig.toml",
    },
  },
  "starship/skill-copies": {
    id: "starship/skill-copies",
    why: "Agents read .agents/skills and .claude/skills before anyone runs bun install, so the repository commits real copies of the skills, and each copy must match the installed @stacbuild/starship version.",
    ways: [
      {
        safety: "safe",
        text: "Run `bunx starship init` and commit .agents/skills and .claude/skills. It writes missing skills, updates copies of another version, and replaces symlinks into node_modules.",
      },
      {
        safety: "care",
        text: "Move your own edits to a Starship skill into a skill with another name, since init overwrites the copy.",
      },
    ],
    example: {
      finding:
        ".agents/skills/writing is a symlink into the installed package, so it is broken in a checkout without node_modules",
      fixed: ".agents/skills/writing/SKILL.md committed, equal to the installed skill",
    },
  },
  "starship/claude-md": {
    id: "starship/claude-md",
    why: "Claude Code loads CLAUDE.md, so a repository whose rules live in AGENTS.md needs a CLAUDE.md that imports it.",
    ways: [
      {
        safety: "safe",
        text: "Run `bunx starship init` to create CLAUDE.md, or add the line `@AGENTS.md` to the CLAUDE.md you have.",
      },
    ],
    example: {
      finding: "missing CLAUDE.md with the line `@AGENTS.md`, so Claude Code never loads AGENTS.md",
      fixed: "CLAUDE.md contains @AGENTS.md",
    },
  },
  "starship/ledger-schema-placeholder": {
    id: "starship/ledger-schema-placeholder",
    why: "Unresolved template schema placeholders break editor YAML schema validation on sunsets.yaml and papercuts.yaml.",
    ways: [
      {
        safety: "safe",
        text: "Run `bunx starship init --force` or replace the placeholder with the relative path to node_modules/@stacbuild/starship/schemas/.",
      },
    ],
    example: {
      finding: "sunsets.yaml still contains unresolved placeholder __STARSHIP_SUNSETS_SCHEMA__",
      fixed:
        "# yaml-language-server: $schema=./node_modules/@stacbuild/starship/schemas/sunsets.schema.json",
    },
  },
  "starship/retired-lint-rule": {
    id: "starship/retired-lint-rule",
    why: "A lint rule Starship retired no longer exists in its plugin, so an entry that names it configures nothing and stops bun lint from loading the generated config.",
    ways: [
      {
        safety: "safe",
        text: "Delete the starship/no-em-dash entry from Starship.oxlint rules and overrides and from each sunset waiveLint list; the prose check step reports em-dashes in every text file git lists.",
      },
      {
        safety: "care",
        text: "Exclude a whole content tree, such as changes/**, with Starship.prose({ exclude }), and write a literal em-dash in data as the \\u2014 escape or &mdash;.",
      },
    ],
    example: {
      finding:
        "Starship.oxlint({ rules }) names the retired lint rule starship/no-em-dash; em-dashes moved to the prose check step",
      fixed: 'Starship.prose({ exclude: ["changes/**"] })',
    },
  },
  "starship/unhonored-waiver": {
    id: "starship/unhonored-waiver",
    why: "A sunset waiveLint entry switches off Oxlint rules and the few check rules that read waivers. An entry that names any other starship rule waives nothing, so the ledger would record an exception that the check never makes.",
    ways: [
      {
        safety: "safe",
        text: "Correct the rule ID when it is a typo. `starship explain` lists every rule.",
      },
      {
        safety: "care",
        text: "Delete the waiveLint entry and fix the finding it was meant to waive.",
      },
      {
        safety: "person",
        text: "Ask the owner to use the setting that covers the rule: waiveDagEdges for one dependency edge between workspaces, Starship.tsconfig({ relax }) for a compiler flag of starship/tsconfig-floor, or Starship.prose({ exclude }) for a tree of imported text.",
      },
    ],
    example: {
      finding:
        "sunset legacy-tsconfig waiveLint for contexts/** names starship/tsconfig-floor, which waiveLint cannot waive",
      fixed:
        "the entry is gone, and contexts/orders/tsconfig.json extends @stacbuild/starship/tsconfig.json",
    },
  },
  "starship/broad-oracle-test-waiver": {
    id: "starship/broad-oracle-test-waiver",
    why: "A directory or glob waiver for oracle/require-oracle-tests also covers every test file added later, so a new unit test under it would never have to become an oracle or a contract test.",
    ways: [
      {
        safety: "safe",
        text: "Replace the directory or glob with one waiveLint entry for each test file that still waits for its migration. `git ls-files <directory>` lists them.",
      },
      {
        safety: "care",
        text: "Migrate the test files to oracle or contract tests and delete the waiveLint entry.",
      },
    ],
    example: {
      finding:
        "sunset legacy-tests waiveLint for packages/orders/** covers more than one file: oracle/require-oracle-tests waivers must list explicit file paths",
      fixed:
        "waiveLint: [{ rule: oracle/require-oracle-tests, path: packages/orders/src/refund.test.ts }]",
    },
  },
  "starship/unstrict-oracles": {
    id: "starship/unstrict-oracles",
    why: "An oracle file in a platform or tooling package promises owned decisions, but without a strict rule `starship oracle` only warns about the code of that package that no oracle owns.",
    ways: [
      {
        safety: "care",
        text: "Add the package to Starship.oracle({ strict: [{ packages: [...] }] }), and list only its thin adapters in exclude.",
      },
      {
        safety: "person",
        text: "Ask the owner for a temporary sunsets.yaml entry whose waiveOwnership lists the package directory, when its other code has no oracles yet.",
      },
    ],
    example: {
      finding:
        "@acme/cloudflare (platform) holds 2 oracle file(s), such as packages/cloudflare/src/jobs-policy.oracle.test.ts, and no Starship.oracle({ strict }) rule selects it",
      fixed:
        'Starship.oracle({ strict: [{ packages: ["@acme/cloudflare"], exclude: ["src/queue-client.ts"] }] })',
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type SetupRuleId = keyof typeof SETUP_RULE_META | "starship/config";
