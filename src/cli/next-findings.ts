import { resolve } from "node:path";
import { Array, Function, Option, Schema, String } from "effect";
import type {
  ClusterSample,
  CompiledPolicy,
  FindingCluster,
  NextFinding,
  NextStep,
} from "../core/index.ts";
import { NEXT_RULES } from "../core/index.ts";
import type { LintReport } from "../lint/index.ts";
import { ruleIdOf } from "../lint/index.ts";
import { owningWorkspace, repoRelative } from "../lint/rules/scope.ts";
import type { OracleLockCheck } from "../oracle/lock.ts";
import type { StepReports } from "./check-reports.ts";
import type { FormatRun } from "./format.ts";
import type { TypecheckRun } from "./typecheck.ts";
import { distinctDiagnostics } from "./typecheck.ts";

type Scope = NextFinding["scope"];

export type WorkspaceKinds = Pick<CompiledPolicy, "workspaces">;

type FindingInput = {
  readonly step: NextStep;
  readonly rule: string;
  readonly group: string;
  readonly scope?: Scope;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly message: string;
};

type LintFindings = {
  readonly findings: ReadonlyArray<NextFinding>;
  readonly guards: ReadonlyMap<string, string>;
};

const OracleGapJson = Schema.Struct({
  id: Schema.String,
  outcome: Schema.String,
  source: Schema.String,
  line: Schema.NullOr(Schema.Int),
  original: Schema.NullOr(Schema.String),
  replacement: Schema.NullOr(Schema.String),
});

const OracleFailureJson = Schema.Struct({
  file: Schema.String,
  test: Schema.String,
  kind: Schema.String,
  detail: Schema.String,
});

const OraclePackageJson = Schema.Struct({
  package: Schema.String,
  name: Schema.NullOr(Schema.String),
  status: Schema.String,
  exitCode: Schema.Int,
  strictOwnership: Schema.Boolean,
  unownedFunctions: Schema.Array(Schema.String),
  gaps: Schema.Array(OracleGapJson),
  failures: Schema.Array(OracleFailureJson),
  problems: Schema.Array(Schema.String),
});

export const OracleRunJson = Schema.Struct({
  exitCode: Schema.Int,
  packages: Schema.Array(OraclePackageJson),
});

export type OracleRunJson = typeof OracleRunJson.Type;

type OraclePackageJson = typeof OraclePackageJson.Type;

const EXPLAIN_POINTER = /\(run `starship explain [^`\s]+`\)/g;

type SampleDraft = { -readonly [Key in keyof ClusterSample]: ClusterSample[Key] };

function finding(input: FindingInput): NextFinding {
  const sample: SampleDraft = { message: input.message };
  if (input.file !== undefined) {
    sample.file = input.file;
  }
  if (input.line !== undefined) {
    sample.line = input.line;
  }
  return {
    step: input.step,
    rule: input.rule,
    group: input.group,
    scope: input.scope ?? {},
    sample,
  };
}

function scopeOf(policy: WorkspaceKinds, file: string | undefined): Scope {
  const owner = file === undefined ? undefined : owningWorkspace(policy.workspaces, file);
  return owner === undefined ? {} : { workspace: owner.name, kind: owner.kind };
}

function namedScope(policy: CompiledPolicy, name: string): Scope {
  const owner = Option.getOrUndefined(
    Array.findFirst(policy.workspaces, (workspace) => workspace.name === name),
  );
  return owner === undefined ? { workspace: name } : { workspace: owner.name, kind: owner.kind };
}

function repoPath(root: string, path: string): string {
  return repoRelative(root, resolve(root, path)) ?? String.replaceAll("\\", "/")(path);
}

function ledgerFindings(steps: StepReports): ReadonlyArray<NextFinding> {
  const sunsets = steps.ledgers?.sunsets;
  const papercuts = steps.ledgers?.papercuts;
  return [
    ...Array.flatMap(sunsets?.report.findings ?? [], (item) =>
      item.level !== "fail"
        ? []
        : [
            finding({
              step: "ledgers",
              rule: item.kind === "schema" ? NEXT_RULES.ledgerSchema : NEXT_RULES.sunset,
              group: item.kind === "schema" ? (sunsets?.file ?? "") : item.id,
              file: sunsets?.file,
              message: Array.join(
                [
                  `${item.id}: ${item.detail}`,
                  ...(item.remove === undefined ? [] : [`Remove: ${item.remove}`]),
                  ...(item.handoff === undefined ? [] : [`Action: ${item.handoff}`]),
                ],
                " ",
              ),
            }),
          ],
    ),
    ...Array.flatMap(papercuts?.report.findings ?? [], (item) =>
      item.level !== "fail"
        ? []
        : [
            finding({
              step: "ledgers",
              rule: NEXT_RULES.ledgerSchema,
              group: papercuts?.file ?? "",
              file: papercuts?.file,
              message: `${item.id}: ${item.detail}`,
            }),
          ],
    ),
  ];
}

function dagFindings(steps: StepReports, policy: CompiledPolicy): ReadonlyArray<NextFinding> {
  return Array.flatMap(steps.dag?.verdicts ?? [], ({ finding: item, level, inactive }) =>
    level !== "fail"
      ? []
      : [
          finding({
            step: "dag",
            rule: item.rule,
            group: item.edge === undefined ? item.file : `${item.edge.from}->${item.edge.to}`,
            scope:
              item.edge === undefined
                ? scopeOf(policy, item.file)
                : namedScope(policy, item.edge.from),
            file: item.file,
            message:
              inactive === undefined
                ? item.detail
                : `${item.detail} (sunset ${inactive.sunset} no longer waives this: ${inactive.detail})`,
          }),
        ],
  );
}

function fileFindings(steps: StepReports, policy: CompiledPolicy): ReadonlyArray<NextFinding> {
  const byFile = (step: NextStep, rule: string, file: string, message: string, line?: number) =>
    finding({ step, rule, group: file, scope: scopeOf(policy, file), file, line, message });
  return [
    ...Array.flatMap(steps.tsconfig?.findings ?? [], (item) =>
      item.level !== "fail" ? [] : [byFile("tsconfig", item.rule, item.file, item.detail)],
    ),
    ...Array.flatMap(steps.context?.findings ?? [], (item) =>
      item.level !== "fail"
        ? []
        : [
            byFile(
              "context",
              item.rule ?? NEXT_RULES.context,
              item.file,
              item.fix === undefined ? item.detail : `${item.detail} Fix: ${item.fix}`,
            ),
          ],
    ),
    ...Array.map(steps.prose?.findings ?? [], (item) =>
      byFile("prose", item.rule, item.file, item.detail, item.line),
    ),
    ...Array.map(steps.e2e?.findings ?? [], (item) =>
      finding({
        step: "e2e",
        rule: item.rule,
        group: item.file ?? item.rule,
        scope: scopeOf(policy, item.file),
        file: item.file,
        message: item.detail,
      }),
    ),
  ];
}

function deadCodeFindings(steps: StepReports, policy: CompiledPolicy): ReadonlyArray<NextFinding> {
  return Array.flatMap(steps.deadcode?.findings ?? [], (item) => {
    if (item.level !== "fail") {
      return [];
    }
    const scope = scopeOf(policy, item.file);
    return [
      finding({
        step: "deadcode",
        rule: item.rule,
        group: scope.workspace ?? item.file,
        scope,
        file: item.file,
        message: item.detail,
      }),
    ];
  });
}

export function lockFindings(lock: OracleLockCheck | undefined): ReadonlyArray<NextFinding> {
  return lock?.status !== "invalid"
    ? []
    : Array.map(lock.problems, (problem) =>
        finding({
          step: "lock",
          rule: NEXT_RULES.lockInvalid,
          group: lock.file,
          file: lock.file,
          message: problem,
        }),
      );
}

export const stepFindings: {
  (policy: CompiledPolicy): (steps: StepReports) => ReadonlyArray<NextFinding>;
  (steps: StepReports, policy: CompiledPolicy): ReadonlyArray<NextFinding>;
} = Function.dual(2, (steps: StepReports, policy: CompiledPolicy): ReadonlyArray<NextFinding> => [
  ...ledgerFindings(steps),
  ...dagFindings(steps, policy),
  ...fileFindings(steps, policy),
  ...deadCodeFindings(steps, policy),
]);

type GuardedMessage = { readonly message: string; readonly guard?: string };

function splitGuard(message: string): GuardedMessage {
  const pointer = [...String.matchAll(EXPLAIN_POINTER)(message)].at(-1);
  if (pointer === undefined || pointer.index === undefined) {
    return { message };
  }
  const end = pointer.index + pointer[0].length;
  const guard = String.trim(String.slice(end)(message));
  return guard.length === 0 ? { message } : { message: String.slice(0, end)(message), guard };
}

export const lintFindings: {
  (root: string, policy: WorkspaceKinds): (report: LintReport) => LintFindings;
  (report: LintReport, root: string, policy: WorkspaceKinds): LintFindings;
} = Function.dual(3, (report: LintReport, root: string, policy: WorkspaceKinds): LintFindings => {
  const guards = new Map<string, string>();
  const findings = Array.flatMap(report.diagnostics, (diagnostic) => {
    if (String.toLowerCase(diagnostic.severity) !== "error") {
      return [];
    }
    const rule = ruleIdOf(diagnostic.code, diagnostic.message);
    const file = repoPath(root, diagnostic.filename);
    const scope = scopeOf(policy, file);
    const group = scope.workspace ?? ".";
    const split = splitGuard(diagnostic.message);
    if (split.guard !== undefined && !guards.has(`${rule}|${group}`)) {
      guards.set(`${rule}|${group}`, split.guard);
    }
    return [
      finding({
        step: "lint",
        rule,
        group,
        scope,
        file,
        line: diagnostic.labels[0]?.span.line,
        message:
          diagnostic.help === undefined
            ? split.message
            : `${split.message} Help: ${diagnostic.help}`,
      }),
    ];
  });
  return { findings, guards };
});

function typecheckRunFinding(message: string, file?: string): NextFinding {
  return finding({
    step: "typecheck",
    rule: NEXT_RULES.typecheckRun,
    group: ".",
    file,
    message,
  });
}

export const typecheckFindings: {
  (policy: CompiledPolicy): (run: TypecheckRun) => ReadonlyArray<NextFinding>;
  (run: TypecheckRun, policy: CompiledPolicy): ReadonlyArray<NextFinding>;
} = Function.dual(2, (run: TypecheckRun, policy: CompiledPolicy): ReadonlyArray<NextFinding> => {
  if (run.status === "refused") {
    return [typecheckRunFinding(run.problem)];
  }
  const failed = Array.filter(run.projects, ({ exitCode }) => exitCode !== 0);
  return [
    ...Array.flatMap(failed, ({ project, exitCode, output, diagnostics }) =>
      diagnostics.length > 0
        ? []
        : [
            typecheckRunFinding(
              `${run.checker} exited ${exitCode} without a diagnostic: ${output}`,
              project,
            ),
          ],
    ),
    ...Array.map(distinctDiagnostics(failed), ({ file, line, message }) => {
      const scope = scopeOf(policy, file);
      return finding({
        step: "typecheck",
        rule: NEXT_RULES.typeError,
        group: scope.workspace ?? ".",
        scope,
        file,
        line,
        message,
      });
    }),
  ];
});

function unformattedFinding(message: string, file?: string): NextFinding {
  return finding({ step: "format", rule: NEXT_RULES.unformatted, group: ".", file, message });
}

export function formatFindings(run: FormatRun): ReadonlyArray<NextFinding> {
  return run.exitCode === 0
    ? []
    : [
        ...Array.map(run.files, (file) => unformattedFinding(`${file} needs formatting`, file)),
        ...(run.problem === "" ? [] : [unformattedFinding(run.problem)]),
      ];
}

export function lintRunFinding(exitCode: number): NextFinding {
  return finding({
    step: "lint",
    rule: NEXT_RULES.lintRun,
    group: ".",
    message: `starship lint exited ${exitCode} without an error diagnostic in its report; run \`starship lint\` and fix the problem it prints.`,
  });
}

export const withGuards: {
  (
    guards: ReadonlyMap<string, string>,
  ): (clusters: ReadonlyArray<FindingCluster>) => ReadonlyArray<FindingCluster>;
  (
    clusters: ReadonlyArray<FindingCluster>,
    guards: ReadonlyMap<string, string>,
  ): ReadonlyArray<FindingCluster>;
} = Function.dual(
  2,
  (
    clusters: ReadonlyArray<FindingCluster>,
    guards: ReadonlyMap<string, string>,
  ): ReadonlyArray<FindingCluster> =>
    Array.map(clusters, (cluster) => {
      const guard = guards.get(cluster.key);
      return guard === undefined ? cluster : { ...cluster, guard };
    }),
);

function packageFindings(
  item: OraclePackageJson,
  root: string,
  policy: CompiledPolicy,
): ReadonlyArray<NextFinding> {
  const dir = repoPath(root, item.package);
  const label = item.name ?? dir;
  const scope = item.name === null ? scopeOf(policy, dir) : namedScope(policy, item.name);
  const at = (rule: string, message: string, file?: string, line?: number): NextFinding =>
    finding({ step: "oracle", rule, group: label, scope, file, line, message });
  const found = [
    ...Array.map(item.failures, (failure) =>
      at(
        NEXT_RULES.oracleFailure,
        `${failure.kind}: ${failure.test.length > 0 ? `${failure.test}: ` : ""}${failure.detail}`,
        repoPath(root, failure.file),
      ),
    ),
    ...Array.map(item.problems, (problem) => at(NEXT_RULES.oracleProblem, problem)),
    ...Array.map(item.gaps, (gap) =>
      at(
        NEXT_RULES.oracleGap,
        gap.original === null || gap.replacement === null
          ? `${gap.outcome} mutant ${gap.id}`
          : `${gap.outcome} mutant ${gap.id}: \`${gap.original}\` -> \`${gap.replacement}\``,
        repoPath(root, gap.source),
        gap.line ?? undefined,
      ),
    ),
    ...Array.map(item.strictOwnership ? item.unownedFunctions : [], (name) =>
      at(NEXT_RULES.oracleUnowned, `no oracle owns ${name}`),
    ),
  ];
  return found.length > 0
    ? found
    : [
        at(
          NEXT_RULES.oracleProblem,
          `starship oracle ${label} ended ${item.status} with exit ${item.exitCode}`,
        ),
      ];
}

export const oracleFindings: {
  (root: string, policy: CompiledPolicy): (run: OracleRunJson) => ReadonlyArray<NextFinding>;
  (run: OracleRunJson, root: string, policy: CompiledPolicy): ReadonlyArray<NextFinding>;
} = Function.dual(
  3,
  (run: OracleRunJson, root: string, policy: CompiledPolicy): ReadonlyArray<NextFinding> => {
    const found = Array.flatMap(run.packages, (item) =>
      item.exitCode === 0 ? [] : packageFindings(item, root, policy),
    );
    return run.exitCode === 0 || found.length > 0
      ? found
      : [
          finding({
            step: "oracle",
            rule: NEXT_RULES.oracleProblem,
            group: ".",
            message: `starship oracle exited ${run.exitCode} without a failing package; run \`starship oracle\` and fix the problem it prints.`,
          }),
        ];
  },
);
