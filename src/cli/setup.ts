import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";
import type { RuleMeta, StarshipConfig } from "../core/index.ts";
import { compilePolicy, packLayers } from "../core/index.ts";
import {
  DAG_RULE_META,
  discoverWorkspaces,
  loadStarshipConfig,
  STARSHIP_CONFIG_FILE,
} from "../dag/index.ts";
import {
  bunVersionProblem,
  decodeOxlintOverrides,
  decodeOxlintRules,
  LEGACY_OXLINT_CONFIGS,
} from "../lint/index.ts";
import type { Sunset } from "../sunset/index.ts";
import { checkSunsets, sunsetWaivers } from "../sunset/index.ts";
import { agentsImportProblem, CLAUDE_FILE } from "./agents-import.ts";
import { PACKAGE_ROOT } from "./package-root.ts";
import { checkPlan, sunsetsFileOf } from "./packs.ts";
import { retiredLintRuleUses } from "./retired.ts";
import { skillProblems } from "./skills.ts";
import { unstrictOraclePackages } from "./strict-ownership.ts";

const LEDGER_SCHEMA_PLACEHOLDERS: ReadonlyArray<string> = [
  "__STARSHIP_SUNSETS_SCHEMA__",
  "__STARSHIP_PAPERCUTS_SCHEMA__",
];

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

export type SetupBlockScope = "all" | "lint" | "none";

export type SetupFinding = {
  readonly rule: SetupRuleId;
  readonly file: string;
  readonly detail: string;
  readonly blocks: SetupBlockScope;
  readonly meta: RuleMeta;
};

export type SetupReport = {
  readonly config: StarshipConfig | undefined;
  readonly findings: ReadonlyArray<SetupFinding>;
  readonly blocksAll: boolean;
  readonly blocksLint: boolean;
};

export type CheckSetupOptions = {
  readonly checkLint?: boolean | undefined;
  readonly checkSkills?: boolean | undefined;
  readonly bunVersion?: string | undefined;
  readonly today?: string | undefined;
  readonly runCommands?: boolean | undefined;
  readonly warnDue?: boolean | undefined;
};

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function isSelfRepo(root: string): boolean {
  try {
    return realpathSync(root) === realpathSync(PACKAGE_ROOT);
  } catch {
    return false;
  }
}

function repoSearchDirs(root: string): ReadonlyArray<string> {
  const dirs = new Set<string>(["."]);
  for (const workspace of discoverWorkspaces(root).workspaces) {
    dirs.add(workspace.dir === "" ? "." : workspace.dir);
  }
  return [...dirs].toSorted((a, b) => a.localeCompare(b));
}

function enablesLint(config: StarshipConfig): boolean {
  const { lintBugs, lintStyle } = packLayers(config);
  return (
    lintBugs !== undefined ||
    lintStyle !== undefined ||
    config.packs.some((pack) => pack.pack === "oxlint")
  );
}

function waivesStaleOxlint(entry: Sunset, file: string): boolean {
  return sunsetWaivers([entry]).lintOverrides.some(
    ({ files, rules }) =>
      STALE_OXLINT_RULE in rules && files.some((pattern) => new Bun.Glob(pattern).match(file)),
  );
}

type StaleOxlintVerdict = { readonly waived: boolean; readonly inactive: string };

function staleOxlintJudge(
  root: string,
  config: StarshipConfig,
  options: CheckSetupOptions,
): (file: string) => StaleOxlintVerdict {
  const sunsetsFile = sunsetsFileOf(config);
  if (sunsetsFile === undefined || !existsSync(join(root, sunsetsFile))) {
    return () => ({ waived: false, inactive: "" });
  }
  const { entries, active, findings } = checkSunsets(root, {
    today: options.today ?? todayIsoDate(),
    file: sunsetsFile,
    runCommands: options.runCommands !== false,
    warnDue: options.warnDue === true,
  });
  const failures = findings.filter(({ level }) => level === "fail");
  const unreadable = failures.some(({ id }) => id === sunsetsFile)
    ? `; ${sunsetsFile} is invalid, so it waives nothing`
    : "";
  return (file) => {
    const blocked = entries.find((entry) => waivesStaleOxlint(entry, file));
    const failure = failures.find(({ id }) => id === blocked?.id);
    return {
      waived: active.some((entry) => waivesStaleOxlint(entry, file)),
      inactive:
        failure === undefined
          ? unreadable
          : `; sunset ${failure.id} no longer waives it: ${failure.detail}`,
    };
  };
}

function staleOxlintFindings(
  root: string,
  dirs: ReadonlyArray<string>,
  config: StarshipConfig,
  options: CheckSetupOptions,
): ReadonlyArray<SetupFinding> {
  const stale = enablesLint(config)
    ? dirs
        .flatMap((dir) =>
          LEGACY_OXLINT_CONFIGS.map((filename) => (dir === "." ? filename : `${dir}/${filename}`)),
        )
        .filter((file) => existsSync(join(root, file)))
    : [];
  if (stale.length === 0) {
    return [];
  }
  const judge = staleOxlintJudge(root, config, options);
  return stale.flatMap((file): ReadonlyArray<SetupFinding> => {
    const { waived, inactive } = judge(file);
    return waived
      ? []
      : [
          {
            rule: STALE_OXLINT_RULE,
            file,
            detail: `stale Oxlint config ${file} conflicts with ${STARSHIP_CONFIG_FILE}${inactive}`,
            blocks: "none",
            meta: SETUP_RULE_META[STALE_OXLINT_RULE],
          },
        ];
  });
}

function hasBunfigLintSection(path: string): boolean {
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(path, "utf8"));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      "lint" in parsed &&
      parsed.lint !== undefined
    );
  } catch {
    return false;
  }
}

function bunfigLintFindings(
  root: string,
  dirs: ReadonlyArray<string>,
): ReadonlyArray<SetupFinding> {
  const findings: Array<SetupFinding> = [];
  for (const dir of dirs) {
    const rel = dir === "." ? "bunfig.toml" : `${dir}/bunfig.toml`;
    const full = join(root, rel);
    if (existsSync(full) && hasBunfigLintSection(full)) {
      findings.push({
        rule: "starship/bunfig-lint",
        file: rel,
        detail: `${rel} defines a [lint] section that overrides Starship's generated lint config`,
        blocks: "none",
        meta: SETUP_RULE_META["starship/bunfig-lint"],
      });
    }
  }
  return findings;
}

function skillFindings(root: string): ReadonlyArray<SetupFinding> {
  return skillProblems(root).map((problem) => ({
    rule: "starship/skill-copies",
    ...problem,
    blocks: "none",
    meta: SETUP_RULE_META["starship/skill-copies"],
  }));
}

function agentsImportFindings(root: string): ReadonlyArray<SetupFinding> {
  const detail = agentsImportProblem(root);
  return detail === undefined
    ? []
    : [
        {
          rule: "starship/claude-md",
          file: CLAUDE_FILE,
          detail,
          blocks: "none",
          meta: SETUP_RULE_META["starship/claude-md"],
        },
      ];
}

function oxlintPackFindings(config: StarshipConfig): ReadonlyArray<SetupFinding> {
  const oxlint = config.packs.find((pack) => pack.pack === "oxlint");
  if (oxlint === undefined) {
    return [];
  }
  const findings: Array<SetupFinding> = [];
  if (oxlint.rules !== undefined) {
    const decoded = decodeOxlintRules(oxlint.rules);
    if (Result.isFailure(decoded)) {
      findings.push({
        rule: "starship/config",
        file: STARSHIP_CONFIG_FILE,
        detail: decoded.failure,
        blocks: "all",
        meta: DAG_RULE_META["starship/config"],
      });
    }
  }
  if (oxlint.overrides !== undefined) {
    const decoded = decodeOxlintOverrides(oxlint.overrides);
    if (Result.isFailure(decoded)) {
      findings.push({
        rule: "starship/config",
        file: STARSHIP_CONFIG_FILE,
        detail: decoded.failure,
        blocks: "all",
        meta: DAG_RULE_META["starship/config"],
      });
    }
  }
  return findings;
}

function ledgerPlaceholderFindings(
  root: string,
  config: StarshipConfig,
): ReadonlyArray<SetupFinding> {
  const plan = checkPlan(config);
  const files = [plan.sunsets, plan.papercuts].filter((file): file is string => file !== undefined);
  const findings: Array<SetupFinding> = [];
  for (const file of files) {
    const full = join(root, file);
    if (!existsSync(full)) {
      continue;
    }
    const content = readFileSync(full, "utf8");
    for (const placeholder of LEDGER_SCHEMA_PLACEHOLDERS) {
      if (content.includes(placeholder)) {
        findings.push({
          rule: "starship/ledger-schema-placeholder",
          file,
          detail: `${file} still contains unresolved placeholder ${placeholder}`,
          blocks: "none",
          meta: SETUP_RULE_META["starship/ledger-schema-placeholder"],
        });
      }
    }
  }
  return findings;
}

function unstrictOracleFindings(root: string, config: StarshipConfig): ReadonlyArray<SetupFinding> {
  const workspaces = discoverWorkspaces(root).workspaces.map(({ name, dir }) => ({ name, dir }));
  return unstrictOraclePackages(root, config, compilePolicy(config, workspaces)).map(
    ({ workspace: { name, kind, dir }, oracleFiles }): SetupFinding => ({
      rule: "starship/unstrict-oracles",
      file: STARSHIP_CONFIG_FILE,
      detail: `${name} (${kind}) holds ${oracleFiles.length} oracle file(s), such as ${join(dir, oracleFiles[0] ?? "")}, and no Starship.oracle({ strict }) rule selects it`,
      blocks: "none",
      meta: SETUP_RULE_META["starship/unstrict-oracles"],
    }),
  );
}

export function checkSetup(root: string, options: CheckSetupOptions = {}): SetupReport {
  const findings: Array<SetupFinding> = [];
  const loaded = loadStarshipConfig(root);
  if (Result.isFailure(loaded)) {
    findings.push({
      rule: "starship/config",
      file: STARSHIP_CONFIG_FILE,
      detail: loaded.failure,
      blocks: "all",
      meta: DAG_RULE_META["starship/config"],
    });
    return {
      config: undefined,
      findings,
      blocksAll: true,
      blocksLint: true,
    };
  }

  const config = loaded.success;
  const oxlintInvalid = oxlintPackFindings(config);
  if (oxlintInvalid.length > 0) {
    return {
      config,
      findings: oxlintInvalid,
      blocksAll: true,
      blocksLint: true,
    };
  }

  if (options.checkLint === true) {
    const bunProblem = bunVersionProblem(options.bunVersion ?? Bun.version);
    if (bunProblem !== undefined) {
      findings.push({
        rule: "starship/bun-version",
        file: "package.json",
        detail: bunProblem,
        blocks: "lint",
        meta: SETUP_RULE_META["starship/bun-version"],
      });
    }
  }

  const dirs = repoSearchDirs(root);
  findings.push(
    ...staleOxlintFindings(root, dirs, config, options),
    ...bunfigLintFindings(root, dirs),
  );

  if (options.checkSkills !== false && !isSelfRepo(root)) {
    findings.push(...skillFindings(root), ...agentsImportFindings(root));
  }

  findings.push(
    ...ledgerPlaceholderFindings(root, config),
    ...retiredLintRuleUses(root, config).map((use): SetupFinding => ({
      rule: "starship/retired-lint-rule",
      ...use,
      blocks: "lint",
      meta: SETUP_RULE_META["starship/retired-lint-rule"],
    })),
    ...unstrictOracleFindings(root, config),
  );

  return {
    config,
    findings,
    blocksAll: findings.some((finding) => finding.blocks === "all"),
    blocksLint: findings.some((finding) => finding.blocks === "all" || finding.blocks === "lint"),
  };
}
