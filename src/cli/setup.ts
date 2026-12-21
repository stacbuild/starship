import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { join, relative } from "node:path";
import { Result } from "effect";
import type { RuleMeta, StarshipConfig } from "../core/index.ts";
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
import { missingOraclePeers, oraclePeerInstalled, oraclePeersProblem } from "../oracle/peers.ts";
import { PACKAGE_ROOT } from "./package-root.ts";
import { checkPlan, declaresOracle } from "./packs.ts";
import { retiredLintRuleUses } from "./retired.ts";
import {
  AGENTS_SKILLS_DIR,
  CLAUDE_SKILLS_DIR,
  skillDirsAreShared,
  starshipSkills,
} from "./skills.ts";

const LEDGER_SCHEMA_PLACEHOLDERS: ReadonlyArray<string> = [
  "__STARSHIP_SUNSETS_SCHEMA__",
  "__STARSHIP_PAPERCUTS_SCHEMA__",
];

export const SETUP_RULE_META = {
  "starship/bun-version": {
    id: "starship/bun-version",
    why: "Starship lint uses bun lint built into Bun 1.5.0 and later.",
    ways: [
      { safety: "safe", text: "Upgrade Bun to 1.5.0 or later with `bun upgrade`." },
      { safety: "person", text: "Pin `packageManager` and `engines.bun` to >= 1.5.0." },
    ],
    example: {
      finding: "bun lint is built into Bun 1.5.0 and later, and this is Bun 1.4.4",
      fixed: "Bun 1.5.0 active on PATH",
    },
  },
  "starship/oracle-peers": {
    id: "starship/oracle-peers",
    why: "Starship.oracle() requires its optional peer dependencies to run mutation gap checks.",
    ways: [
      {
        safety: "safe",
        text: "Install the missing oracle peer dependencies reported in the finding.",
      },
      {
        safety: "person",
        text: "Remove Starship.oracle() from starship.config.ts if this repository does not run oracles.",
      },
    ],
    example: {
      finding: "Starship.oracle() needs missing peer dependency @tanstack/oracles",
      fixed: "bun add -d @tanstack/oracles vitest fast-check esbuild",
    },
  },
  "starship/stale-oxlint-config": {
    id: "starship/stale-oxlint-config",
    why: "Starship compiles Oxlint config directly from starship.config.ts, so standalone Oxlint configs drift and mislead editors.",
    ways: [
      {
        safety: "safe",
        text: "Move ignorePatterns, rules, overrides, and externalImports into starship.config.ts (Starship.oxlint / Starship.externalImports) and delete the standalone Oxlint config.",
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
  "starship/skills-links": {
    id: "starship/skills-links",
    why: "Linked skills in .agents/skills and .claude/skills keep coding agents aligned with the installed @stacbuild/starship version.",
    ways: [
      {
        safety: "safe",
        text: "Run `bunx starship init` (or `bunx starship init --force` to fix wrong targets).",
      },
      {
        safety: "safe",
        text: "Remove any broken symlink pointing into @stacbuild/starship/skills.",
      },
    ],
    example: {
      finding: "missing skill symlink .agents/skills/writing",
      fixed: "bunx starship init links every shipped Starship skill",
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
} satisfies { readonly [id: string]: RuleMeta };

export type SetupRuleId = keyof typeof SETUP_RULE_META | "starship/config";

export type SetupBlockScope = "all" | "lint" | "oracle" | "none";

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
  readonly blocksOracle: boolean;
};

export type CheckSetupOptions = {
  readonly checkLint?: boolean | undefined;
  readonly checkOracle?: boolean | undefined;
  readonly checkSkills?: boolean | undefined;
  readonly bunVersion?: string | undefined;
  readonly peerInstalled?: ((name: string) => boolean) | undefined;
};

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

function staleOxlintFindings(
  root: string,
  dirs: ReadonlyArray<string>,
): ReadonlyArray<SetupFinding> {
  const findings: Array<SetupFinding> = [];
  for (const dir of dirs) {
    for (const filename of LEGACY_OXLINT_CONFIGS) {
      const rel = dir === "." ? filename : `${dir}/${filename}`;
      if (existsSync(join(root, rel))) {
        findings.push({
          rule: "starship/stale-oxlint-config",
          file: rel,
          detail: `stale Oxlint config ${rel} conflicts with ${STARSHIP_CONFIG_FILE}`,
          blocks: "none",
          meta: SETUP_RULE_META["starship/stale-oxlint-config"],
        });
      }
    }
  }
  return findings;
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

function skillLinkFindings(root: string): ReadonlyArray<SetupFinding> {
  const findings: Array<SetupFinding> = [];
  const meta = SETUP_RULE_META["starship/skills-links"];
  const shipped = starshipSkills();
  const shippedNames = new Set(shipped.map((skill) => skill.name));
  const bases = skillDirsAreShared(root)
    ? [AGENTS_SKILLS_DIR]
    : [AGENTS_SKILLS_DIR, CLAUDE_SKILLS_DIR];

  for (const skill of shipped) {
    const expected = realpathSync(skill.dir);
    for (const base of bases) {
      const rel = `${base}/${skill.name}`;
      const full = join(root, rel);
      const stat = lstatSync(full, { throwIfNoEntry: false });
      if (stat === undefined) {
        findings.push({
          rule: "starship/skills-links",
          file: rel,
          detail: `missing skill symlink ${rel}`,
          blocks: "none",
          meta,
        });
        continue;
      }
      if (!stat.isSymbolicLink()) {
        findings.push({
          rule: "starship/skills-links",
          file: rel,
          detail: `${rel} is not a symlink`,
          blocks: "none",
          meta,
        });
        continue;
      }
      let resolved: string | undefined;
      try {
        resolved = realpathSync(full);
      } catch {
        resolved = undefined;
      }
      if (resolved !== expected || !existsSync(join(full, "SKILL.md"))) {
        findings.push({
          rule: "starship/skills-links",
          file: rel,
          detail: `${rel} does not point to the installed @stacbuild/starship skill ${skill.name}`,
          blocks: "none",
          meta,
        });
      }
    }
  }

  for (const base of bases) {
    const dir = join(root, base);
    if (!existsSync(dir)) {
      continue;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (shippedNames.has(entry.name)) {
        continue;
      }
      const full = join(dir, entry.name);
      const stat = lstatSync(full, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink() !== true) {
        continue;
      }
      const target = readlinkSync(full).replaceAll("\\", "/");
      if (
        (target.includes("@stacbuild/starship/skills/") || target.includes("/starship/skills/")) &&
        !existsSync(full)
      ) {
        findings.push({
          rule: "starship/skills-links",
          file: relative(root, full).replaceAll("\\", "/"),
          detail: `broken Starship skill symlink ${base}/${entry.name} -> ${target}`,
          blocks: "none",
          meta,
        });
      }
    }
  }

  return findings;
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
      blocksOracle: true,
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
      blocksOracle: true,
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

  if (options.checkOracle === true && declaresOracle(config)) {
    const missing = missingOraclePeers(options.peerInstalled ?? oraclePeerInstalled);
    if (missing.length > 0) {
      findings.push({
        rule: "starship/oracle-peers",
        file: "package.json",
        detail: oraclePeersProblem(missing),
        blocks: "oracle",
        meta: SETUP_RULE_META["starship/oracle-peers"],
      });
    }
  }

  const dirs = repoSearchDirs(root);
  findings.push(...staleOxlintFindings(root, dirs), ...bunfigLintFindings(root, dirs));

  if (options.checkSkills !== false && !isSelfRepo(root)) {
    findings.push(...skillLinkFindings(root));
  }

  findings.push(
    ...ledgerPlaceholderFindings(root, config),
    ...retiredLintRuleUses(root, config).map((use): SetupFinding => ({
      rule: "starship/retired-lint-rule",
      ...use,
      blocks: "lint",
      meta: SETUP_RULE_META["starship/retired-lint-rule"],
    })),
  );

  return {
    config,
    findings,
    blocksAll: findings.some((finding) => finding.blocks === "all"),
    blocksLint: findings.some((finding) => finding.blocks === "all" || finding.blocks === "lint"),
    blocksOracle: findings.some(
      (finding) => finding.blocks === "all" || finding.blocks === "oracle",
    ),
  };
}
