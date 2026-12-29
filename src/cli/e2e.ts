import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { Array, Function, Option, Record, Schema, String } from "effect";
import type {
  CompiledPolicy,
  CompiledWorkspace,
  E2eCoverageConfig,
  E2ePack,
  PolicyFinding,
  RuleMeta,
} from "../core/index.ts";
import { formatCliFinding, isProductionFile, isSourceFile } from "../core/index.ts";
import { DAG_RULE_META, ownerDir } from "../dag/index.ts";
import { LINT_RULE_META } from "../lint/index.ts";
import { ciRunsE2e, isCiWorkflow } from "./e2e-ci.ts";
import { requestCovers, routeCovered } from "./e2e-paths.ts";
import { e2eSources } from "./e2e-sources.ts";
import { apiTargets, routeTargets, unionTargets } from "./e2e-targets.ts";
import type { E2eUsage, SourceFile } from "./e2e-usage.ts";
import { collectUsage } from "./e2e-usage.ts";
import type { Section } from "./sections.ts";

export const E2E_RULE_META = {
  "starship/e2e-uncovered": {
    id: "starship/e2e-uncovered",
    why: "Every API endpoint, file route, and opted-in job tag the system exposes is a path a user or caller takes; an E2E test drives each one through the deployed system, or the config says why it cannot.",
    ways: [
      {
        safety: "care",
        text: "Add an E2E test that calls the endpoint through the typed API client (`client.<group>.<endpoint>`), requests its path with its HTTP method, visits the route, or sends the job tag.",
      },
      {
        safety: "person",
        text: "Add the target to Starship.e2e coverage.exempt with a `why` the owner agrees to.",
      },
    ],
    example: {
      finding: "admin.listUsers (GET /admin/users) has no E2E test",
      fixed: "tooling/e2e/src/admin.e2e.test.ts calls client.admin.listUsers()",
    },
  },
  "starship/e2e-stale-exempt": {
    id: "starship/e2e-stale-exempt",
    why: "An exemption outlives its reason once the target is gone or an E2E test covers it, and a stale entry hides the next target that reuses its name.",
    ways: [
      {
        safety: "safe",
        text: "Delete the entry from Starship.e2e coverage.exempt.",
      },
    ],
    example: {
      finding: "coverage.exempt lists admin.ticketFairyEvent, which an E2E test now covers",
      fixed: "coverage.exempt no longer lists admin.ticketFairyEvent",
    },
  },
  "starship/e2e-not-in-ci": {
    id: "starship/e2e-not-in-ci",
    why: "The e2e step counts the targets E2E files name and never runs a browser, so without a CI step that runs the E2E tests a broken page passes every check.",
    ways: [
      {
        safety: "care",
        text: "Add a CI step that runs the E2E workspace's tests against a running stack, such as `bun --cwd tooling/e2e run e2e` or `e2e run`.",
      },
    ],
    example: {
      finding:
        "no step in .github/workflows/ci.yml runs the tests of E2E workspace @acme/e2e, so they pass only when someone runs them by hand",
      fixed: "- run: bun --cwd tooling/e2e run e2e",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type E2eReport = {
  readonly workspaces: number;
  readonly disabled?: string | undefined;
  readonly targets: number | undefined;
  readonly covered: number;
  readonly exempt: number;
  readonly findings: ReadonlyArray<PolicyFinding>;
  readonly warnings: ReadonlyArray<PolicyFinding>;
};

type Target = {
  readonly id: string;
  readonly label: string;
  readonly way: string;
  readonly file: string;
  readonly covered: boolean;
};

type CoverageReport = {
  readonly targets: ReadonlyArray<Target>;
  readonly findings: ReadonlyArray<PolicyFinding>;
};

const Scripts = Schema.Record(Schema.String, Schema.String);

type Scripts = typeof Scripts.Type;

const Manifest = Schema.Struct({ scripts: Schema.optionalKey(Scripts) });

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));

const RETRY_FLAG =
  /(?:^|\s)--(retries|retry|rerun-each|repeat-each)(?:=(\S*)|\s+([^\s-]\S*)|(?=\s|$))/g;

const CODE_FILE = /\.(?:ts|tsx)$/;

function readText(root: string, file: string): string {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return "";
  }
}

function configFinding(detail: string): PolicyFinding {
  return {
    rule: "starship/config",
    file: "starship.config.ts",
    detail,
    meta: DAG_RULE_META["starship/config"],
  };
}

function scriptsOf(root: string, dir: string): Scripts {
  return Option.match(decodeManifest(readText(root, posix.join(dir, "package.json"))), {
    onNone: () => ({}),
    onSome: (manifest) => manifest.scripts ?? {},
  });
}

function scriptFindings(root: string, workspace: CompiledWorkspace): ReadonlyArray<PolicyFinding> {
  const file = posix.join(workspace.dir, "package.json");
  return Array.flatMap(Record.toEntries(scriptsOf(root, workspace.dir)), ([name, script]) =>
    Array.flatMap([...String.matchAll(RETRY_FLAG)(script)], (match) => {
      const flag = match[1] ?? "";
      const allowed = flag === "repeat-each" ? "1" : "0";
      return (match[2] ?? match[3]) === allowed
        ? []
        : [
            {
              rule: "starship/e2e-no-retries",
              file,
              detail: `script "${name}" of E2E workspace ${workspace.name} passes --${flag}; E2E tests run once, so drop the flag or set it to ${allowed}.`,
              meta: LINT_RULE_META["starship/e2e-no-retries"],
            },
          ];
    }),
  );
}

function ciWarnings(
  root: string,
  workspaces: ReadonlyArray<CompiledWorkspace>,
  files: ReadonlyArray<string>,
): ReadonlyArray<PolicyFinding> {
  const workflows = Array.filter(files, isCiWorkflow);
  const [first] = workflows;
  if (first === undefined) {
    return [];
  }
  const texts = Array.map(workflows, (file) => readText(root, file));
  const rootScripts = scriptsOf(root, ".");
  return Array.flatMap(workspaces, ({ name, dir }) =>
    ciRunsE2e(texts, rootScripts, { name, dir, scripts: scriptsOf(root, dir) })
      ? []
      : [
          {
            rule: "starship/e2e-not-in-ci",
            file: first,
            detail: `no step in ${Array.join(workflows, ", ")} runs the tests of E2E workspace ${name}, so they pass only when someone runs them by hand.`,
            meta: E2E_RULE_META["starship/e2e-not-in-ci"],
          },
        ],
  );
}

type Sources = {
  readonly root: string;
  readonly files: ReadonlyArray<string>;
  readonly dirs: ReadonlyArray<string>;
};

function ownedFiles(
  sources: Sources,
  dir: string,
  keep: (relative: string) => boolean,
): ReadonlyArray<SourceFile> {
  return Array.flatMap(sources.files, (file) => {
    const relative = dir === "." ? file : String.slice(dir.length + 1)(file);
    return ownerDir(sources.dirs, file) === dir && keep(relative)
      ? [{ file, source: readText(sources.root, file) }]
      : [];
  });
}

const isCodeFile = (relative: string): boolean =>
  CODE_FILE.test(relative) && isProductionFile(relative);

function packageFiles(
  sources: Sources,
  policy: CompiledPolicy,
  name: string,
  under: string | undefined,
): ReadonlyArray<SourceFile> | undefined {
  const workspace = Option.getOrUndefined(
    Array.findFirst(policy.workspaces, (candidate) => candidate.name === name),
  );
  const prefix = under === undefined ? "" : `${String.replaceAll(/^\.\/|\/+$/g, "")(under)}/`;
  return workspace === undefined
    ? undefined
    : ownedFiles(
        sources,
        workspace.dir,
        (relative) => String.startsWith(prefix)(relative) && isCodeFile(relative),
      );
}

function coverageTargets(
  sources: Sources,
  policy: CompiledPolicy,
  coverage: E2eCoverageConfig,
  usage: E2eUsage,
): CoverageReport {
  const findings: Array<PolicyFinding> = [];
  const targets: Array<Target> = [];
  const missing = (what: string, name: string): void => {
    findings.push(
      configFinding(`Starship.e2e coverage.${what} names ${name}, which no workspace resolves to`),
    );
  };
  const empty = (what: string, detail: string): void => {
    findings.push(
      configFinding(
        `Starship.e2e coverage.${what} discovered 0 ${detail}, so the step would check nothing`,
      ),
    );
  };
  if (coverage.api !== undefined) {
    const files = packageFiles(sources, policy, coverage.api.package, undefined);
    const found = apiTargets(files ?? []);
    if (files === undefined) {
      missing("api", coverage.api.package);
    } else if (found.length === 0) {
      empty("api", `HttpApiEndpoint targets in ${coverage.api.package}`);
    }
    for (const target of found) {
      const request = Array.join([target.method ?? [], target.path].flat(), " ");
      targets.push({
        id: target.id,
        label: `${target.id} (${request})`,
        way: `calls it or requests ${request}`,
        file: target.file,
        covered:
          (target.member !== undefined && usage.members.has(target.member)) ||
          (target.call !== undefined && usage.calls.has(target.call)) ||
          Array.some(usage.requests, (request) => requestCovers(target, request, found)),
      });
    }
  }
  if (coverage.routes !== undefined) {
    const dir = coverage.routes.dir ?? "src/routes";
    const files = packageFiles(sources, policy, coverage.routes.package, dir);
    const found = routeTargets(files ?? []);
    if (files === undefined) {
      missing("routes", coverage.routes.package);
    } else if (found.length === 0) {
      empty("routes", `route targets in ${coverage.routes.package} under ${dir}`);
    }
    for (const target of found) {
      targets.push({
        id: target.path,
        label: `route ${target.path}`,
        way: "names its path",
        file: target.file,
        covered: routeCovered(target.path, usage.strings),
      });
    }
  }
  for (const union of coverage.unions ?? []) {
    const files = packageFiles(sources, policy, union.package, undefined);
    if (files === undefined) {
      missing("unions", union.package);
      continue;
    }
    const found = unionTargets(files, union.export);
    if (found === undefined) {
      findings.push(
        configFinding(
          `Starship.e2e coverage.unions names ${union.export}, which no production file of ${union.package} declares as a module-level const`,
        ),
      );
    } else if (found.tags.length === 0) {
      empty("unions", `Schema.TaggedStruct tags in ${union.export} of ${union.package}`);
    }
    for (const tag of found?.tags ?? []) {
      targets.push({
        id: `${union.export}:${tag}`,
        label: `${union.export} tag "${tag}"`,
        way: "names it",
        file: found?.file ?? union.package,
        covered: usage.strings.has(tag),
      });
    }
  }
  const unique = new Map(Array.map(targets, (target) => [target.label, target]));
  return { targets: [...unique.values()], findings };
}

function judgeCoverage(
  report: CoverageReport,
  exempt: E2eCoverageConfig["exempt"],
): ReadonlyArray<PolicyFinding> {
  const exemptions = new Map(Array.map(exempt ?? [], (entry) => [entry.target, entry]));
  const byId = new Map(
    Array.map(
      [
        ...Array.filter(report.targets, ({ covered }) => covered),
        ...Array.filter(report.targets, ({ covered }) => !covered),
      ],
      (target) => [target.id, target],
    ),
  );
  return [
    ...report.findings,
    ...Array.flatMap(report.targets, (target) =>
      target.covered || exemptions.has(target.id)
        ? []
        : [
            {
              rule: "starship/e2e-uncovered",
              file: target.file,
              detail: `${target.label} has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import ${target.way}.`,
              meta: E2E_RULE_META["starship/e2e-uncovered"],
            },
          ],
    ),
    ...Array.flatMap([...exemptions.keys()], (id) => {
      const target = byId.get(id);
      const reason =
        target === undefined
          ? "which matches no API endpoint, route, or union tag"
          : target.covered
            ? "which an E2E test now covers"
            : undefined;
      return reason === undefined
        ? []
        : [
            {
              rule: "starship/e2e-stale-exempt",
              file: "starship.config.ts",
              detail: `Starship.e2e coverage.exempt lists ${id}, ${reason}.`,
              meta: E2E_RULE_META["starship/e2e-stale-exempt"],
            },
          ];
    }),
  ];
}

export const checkE2e: {
  (
    pack: E2ePack,
    policy: CompiledPolicy,
    files: ReadonlyArray<string>,
  ): (root: string) => E2eReport;
  (root: string, pack: E2ePack, policy: CompiledPolicy, files: ReadonlyArray<string>): E2eReport;
} = Function.dual(
  4,
  (
    root: string,
    pack: E2ePack,
    policy: CompiledPolicy,
    files: ReadonlyArray<string>,
  ): E2eReport => {
    if ("disabled" in pack) {
      return {
        workspaces: 0,
        disabled: pack.why,
        targets: undefined,
        covered: 0,
        exempt: 0,
        findings: [],
        warnings: [],
      };
    }
    const sources: Sources = {
      root,
      files,
      dirs: Array.map(policy.workspaces, (workspace) => workspace.dir),
    };
    const workspaces = Array.flatMap(pack.workspaces, (name) => {
      const found = Option.getOrUndefined(
        Array.findFirst(policy.workspaces, (workspace) => workspace.name === name),
      );
      return found === undefined ? [] : [found];
    });
    const unresolved = Array.map(
      Array.filter(
        pack.workspaces,
        (name) => !Array.some(workspaces, (workspace) => workspace.name === name),
      ),
      (name) => configFinding(`Starship.e2e workspace ${name} resolves to no workspace`),
    );
    const scripts = Array.flatMap(workspaces, (workspace) => scriptFindings(root, workspace));
    const warnings = ciWarnings(root, workspaces, files);
    const coverage = pack.coverage;
    if (coverage === undefined || coverage === false) {
      return {
        workspaces: workspaces.length,
        targets: undefined,
        covered: 0,
        exempt: 0,
        findings: [...unresolved, ...scripts],
        warnings,
      };
    }
    const owned = Array.flatMap(workspaces, (workspace) =>
      ownedFiles(sources, workspace.dir, isSourceFile),
    );
    const usage = collectUsage(e2eSources(root, files, owned));
    const report = coverageTargets(sources, policy, coverage, usage);
    return {
      workspaces: workspaces.length,
      targets: report.targets.length,
      covered: Array.filter(report.targets, (target) => target.covered).length,
      exempt: (coverage.exempt ?? []).length,
      findings: [...unresolved, ...scripts, ...judgeCoverage(report, coverage.exempt)],
      warnings,
    };
  },
);

function indent(text: string): string {
  return Array.join(
    Array.map(String.split(text, "\n"), (line) => `  ${line}`),
    "\n",
  );
}

function failureLine(finding: PolicyFinding): string {
  return `✗ e2e ${String.trimStart(indent(formatCliFinding(finding)))}`;
}

function warningLines(finding: PolicyFinding): ReadonlyArray<string> {
  return [
    `! e2e (${finding.rule}): ${finding.detail}`,
    ...Array.map(finding.meta.ways, (way) => `    fix:     ${way.text}`),
    `  explain: starship explain ${finding.rule}`,
  ];
}

export function e2eSection(report: E2eReport): Section {
  if (report.disabled !== undefined) {
    return {
      lines: [`✓ e2e: disabled (${report.disabled})`],
      failures: 0,
    };
  }
  const warnings = Array.flatMap(report.warnings, warningLines);
  if (report.findings.length === 0) {
    const coverage =
      report.targets === undefined
        ? "coverage off"
        : `${report.covered}/${report.targets} target(s) declared, not run (${report.exempt} exempt)`;
    return {
      lines: [`✓ e2e: ${report.workspaces} workspace(s), no retries, ${coverage}`, ...warnings],
      failures: 0,
    };
  }
  return {
    lines: [...Array.map(report.findings, failureLine), ...warnings],
    failures: report.findings.length,
  };
}
