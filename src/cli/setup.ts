import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Option, Order, Predicate, Result, String } from "effect";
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
import { checkSunsets, sunsetPathMatcher, sunsetWaivers } from "../sunset/index.ts";
import { addedFiles } from "./added-files.ts";
import { agentsImportProblem, CLAUDE_FILE } from "./agents-import.ts";
import { PACKAGE_ROOT } from "./package-root.ts";
import { checkPlan, sunsetsFileOf } from "./packs.ts";
import { retiredLintRuleUses } from "./retired.ts";
import type { SetupRuleId } from "./setup-meta.ts";
import { SETUP_RULE_META, STALE_OXLINT_RULE } from "./setup-meta.ts";
import { skillProblems } from "./skills.ts";
import { unstrictOraclePackages } from "./strict-ownership.ts";
import { broadOracleTestWaivers, unhonoredWaivers } from "./waiver-rules.ts";

export { SETUP_RULE_META } from "./setup-meta.ts";
export type { SetupRuleId } from "./setup-meta.ts";

const LEDGER_SCHEMA_PLACEHOLDERS: ReadonlyArray<string> = [
  "__STARSHIP_SUNSETS_SCHEMA__",
  "__STARSHIP_PAPERCUTS_SCHEMA__",
];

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
  readonly since?: string | undefined;
};

export function todayIsoDate(): string {
  return String.slice(0, 10)(new Date().toISOString());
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
  return Array.sort(
    [...dirs],
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );
}

function enablesLint(config: StarshipConfig): boolean {
  const { lintBugs, lintStyle } = packLayers(config);
  return (
    lintBugs !== undefined ||
    lintStyle !== undefined ||
    Array.some(config.packs, (pack) => pack.pack === "oxlint")
  );
}

type AddedFiles = () => ReadonlySet<string>;

function waivesStaleOxlint(root: string, entry: Sunset, file: string, added: AddedFiles): boolean {
  return Array.some(
    sunsetWaivers([entry]).lintOverrides,
    ({ files, rules }) =>
      STALE_OXLINT_RULE in rules &&
      Array.some(files, (pattern) => sunsetPathMatcher(root, pattern)(file)) &&
      (files.includes(file) || !added().has(file)),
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
  const failures = Array.filter(findings, ({ level }) => level === "fail");
  const unreadable = Array.some(failures, ({ id }) => id === sunsetsFile)
    ? `; ${sunsetsFile} is invalid, so it waives nothing`
    : "";
  const added = addedFiles(root, options.since);
  return (file) => {
    const blocked = Option.getOrUndefined(
      Array.findFirst(entries, (entry) => waivesStaleOxlint(root, entry, file, added)),
    );
    const failure = Option.getOrUndefined(
      Array.findFirst(failures, ({ id }) => id === blocked?.id),
    );
    return {
      waived: Array.some(active, (entry) => waivesStaleOxlint(root, entry, file, added)),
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
    ? Array.filter(
        Array.flatMap(dirs, (dir) =>
          Array.map(LEGACY_OXLINT_CONFIGS, (filename) =>
            dir === "." ? filename : `${dir}/${filename}`,
          ),
        ),
        (file) => existsSync(join(root, file)),
      )
    : [];
  if (stale.length === 0) {
    return [];
  }
  const judge = staleOxlintJudge(root, config, options);
  return Array.flatMap(stale, (file): ReadonlyArray<SetupFinding> => {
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
  return Array.map(skillProblems(root), (problem) => ({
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
  const oxlint = Option.getOrUndefined(
    Array.findFirst(config.packs, (pack) => pack.pack === "oxlint"),
  );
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
  const files = Array.filter(
    [plan.sunsets, plan.papercuts],
    (file): file is string => file !== undefined,
  );
  const findings: Array<SetupFinding> = [];
  for (const file of files) {
    const full = join(root, file);
    if (!existsSync(full)) {
      continue;
    }
    const content = readFileSync(full, "utf8");
    for (const placeholder of LEDGER_SCHEMA_PLACEHOLDERS) {
      if (String.includes(placeholder)(content)) {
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
  const workspaces = Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({
    name,
    dir,
  }));
  return Array.map(
    unstrictOraclePackages(root, config, compilePolicy(config, workspaces)),
    ({ workspace: { name, kind, dir }, oracleFiles }): SetupFinding => ({
      rule: "starship/unstrict-oracles",
      file: STARSHIP_CONFIG_FILE,
      detail: `${name} (${kind}) holds ${oracleFiles.length} oracle file(s), such as ${join(dir, oracleFiles[0] ?? "")}, and no Starship.oracle({ strict }) rule selects it`,
      blocks: "none",
      meta: SETUP_RULE_META["starship/unstrict-oracles"],
    }),
  );
}

export const checkSetup: {
  (options?: CheckSetupOptions): (root: string) => SetupReport;
  (root: string, options?: CheckSetupOptions): SetupReport;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (root: string, options: CheckSetupOptions = {}): SetupReport => {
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
      ...Array.map(retiredLintRuleUses(root, config), (use): SetupFinding => ({
        rule: "starship/retired-lint-rule",
        ...use,
        blocks: "lint",
        meta: SETUP_RULE_META["starship/retired-lint-rule"],
      })),
      ...Array.map(unhonoredWaivers(root, config), (waiver): SetupFinding => ({
        rule: "starship/unhonored-waiver",
        ...waiver,
        blocks: "lint",
        meta: SETUP_RULE_META["starship/unhonored-waiver"],
      })),
      ...Array.map(broadOracleTestWaivers(root, config), (waiver): SetupFinding => ({
        rule: "starship/broad-oracle-test-waiver",
        ...waiver,
        blocks: "lint",
        meta: SETUP_RULE_META["starship/broad-oracle-test-waiver"],
      })),
      ...unstrictOracleFindings(root, config),
    );

    return {
      config,
      findings,
      blocksAll: Array.some(findings, (finding) => finding.blocks === "all"),
      blocksLint: Array.some(
        findings,
        (finding) => finding.blocks === "all" || finding.blocks === "lint",
      ),
    };
  },
);
