import { Array, Option, String } from "effect";
import type { FixWay, NextError, NextReport } from "../core/index.ts";
import { Objective } from "../core/index.ts";

type Cases = typeof Objective.cases;

type CaseOf<Tag extends keyof Cases> = Cases[Tag]["Type"];

const LABEL_WIDTH = 9;

const CONTINUATION = String.repeat(LABEL_WIDTH + 2)(" ");

const PREVIEW_CHARS = 160;

const NEXT = "starship next";

export const COHERENCE_AUDIT: ReadonlyArray<string> = [
  "Before you ask a human to lock, run `starship laws --package <pkg>` for each touched package.",
  "Read each touched feature's laws together, top to bottom: no stale headline, no stray or repeated bullet.",
  "Follow step 10 of the `oracles-design` skill: rewrite split laws as one, and never drop a real rule.",
];

function field(label: string, value: string): ReadonlyArray<string> {
  const [first = "", ...rest] = String.split(value, "\n");
  return [
    `  ${String.padEnd(LABEL_WIDTH)(`${label}:`)}${first}`,
    ...Array.map(rest, (line) => `${CONTINUATION}${line}`),
  ];
}

function fields(label: string, values: ReadonlyArray<string>): ReadonlyArray<string> {
  return values.length === 0 ? [] : field(label, Array.join(values, "\n"));
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function preview(message: string): string {
  const flat = String.trim(String.replaceAll(/\s+/g, " ")(message));
  return flat.length <= PREVIEW_CHARS ? flat : `${String.slice(0, PREVIEW_CHARS - 3)(flat)}...`;
}

function wayText(way: FixWay): string {
  return `[${way.safety}] ${way.text}`;
}

function setupLines(objective: CaseOf<"Setup">): ReadonlyArray<string> {
  return [
    `✗ next: fix setup (${objective.rule})`,
    ...field("file", objective.file),
    ...field("detail", objective.detail),
    ...field("fix", wayText(objective.fix)),
    ...fields("run", objective.commands),
    ...field("verify", objective.verify),
    ...field("then", NEXT),
  ];
}

function gateLines(objective: CaseOf<"HumanGate">): ReadonlyArray<string> {
  const laws = objective.laws;
  return [
    `■ next: stop for human approval (${objective.gate})`,
    ...field("detail", objective.detail),
    ...(laws === undefined
      ? []
      : fields("laws", [
          ...Array.map(laws.added, (id) => `+ added ${id}`),
          ...Array.map(laws.changed, (id) => `~ changed ${id}`),
          ...Array.map(laws.removed, (id) => `- removed ${id}`),
        ])),
    ...(objective.rule === undefined
      ? []
      : field("rule", `${objective.rule}  (run \`starship explain ${objective.rule}\`)`)),
    ...fields("files", objective.files ?? []),
    ...(objective.gate === "oracle-lock" ? fields("audit", COHERENCE_AUDIT) : []),
    ...field("ask", objective.ask),
    ...fields("never", objective.never),
    ...field("resume", objective.resume),
  ];
}

function scopeText(objective: CaseOf<"Cluster">): string {
  const { scope, files, omitted, findings } = objective;
  const owner = scope.workspace ?? scope.file ?? "repository";
  const kind = scope.kind === undefined ? "" : ` (${scope.kind})`;
  return `${owner}${kind}: ${plural(files.length + omitted.files, "file")}, ${plural(findings, "finding")}`;
}

function fileLines(objective: CaseOf<"Cluster">): ReadonlyArray<string> {
  const listed = Array.map(objective.files, ({ file }) => {
    const sample = Option.getOrUndefined(
      Array.findFirst(objective.samples, (candidate) => candidate.file === file),
    );
    const at = sample?.line === undefined ? file : `${file}:${sample.line}`;
    return sample === undefined ? at : `${at}  ${preview(sample.message)}`;
  });
  const more =
    objective.omitted.files > 0 ? [`(+${plural(objective.omitted.files, "more file")})`] : [];
  const unfiled = Array.flatMap(objective.samples, ({ file, message }) =>
    file === undefined ? [preview(message)] : [],
  );
  return [...fields("files", [...listed, ...more]), ...fields("detail", unfiled)];
}

function clusterLines(
  objective: CaseOf<"Cluster">,
  remaining: NextReport["remaining"],
): ReadonlyArray<string> {
  const others = Math.max(0, remaining.clusters - 1);
  return [
    `✗ next: 1 cluster to fix (${objective.layer}, ${objective.fixClass})`,
    ...field(
      "rule",
      objective.explain === undefined
        ? objective.rule
        : `${objective.rule}  (run \`${objective.explain}\`)`,
    ),
    ...field("scope", scopeText(objective)),
    ...fileLines(objective),
    ...(objective.fix === undefined ? [] : field("fix", wayText(objective.fix))),
    ...(objective.guard === undefined ? [] : field("guard", objective.guard)),
    ...field("verify", objective.verify),
    ...field(
      "then",
      `${NEXT}   (${plural(others, "more cluster")}, ${plural(remaining.findings, "finding")} evaluated)`,
    ),
  ];
}

function rungLines(objective: CaseOf<"Rung">): ReadonlyArray<string> {
  const config = objective.config;
  return [
    `→ next rung: ${objective.rung} (${objective.layer})`,
    ...field("why", objective.why),
    ...(config === undefined
      ? []
      : field(
          "config",
          Array.join(
            [
              `${config.file}, ${config.at}${config.target === undefined ? "" : ` of ${config.target}`}:`,
              ...Array.map(String.split(config.snippet, "\n"), (line) => `  ${line}`),
            ],
            "\n",
          ),
        )),
    ...(objective.install === undefined ? [] : field("install", objective.install)),
    ...field("read", objective.skill),
    ...field("verify", objective.verify),
    ...field("then", NEXT),
  ];
}

function doneLines(report: NextReport): ReadonlyArray<string> {
  return [
    "✓ Full Starship: every applicable rung is on and starship check passes.",
    ...fields(
      "skipped",
      Array.map(report.rungs.skipped, ({ rung, reason }) => `${rung} (${reason})`),
    ),
  ];
}

export function formatNextText(report: NextReport): string {
  const lines = Objective.match(report.objective, {
    Setup: setupLines,
    HumanGate: gateLines,
    Cluster: (objective) => clusterLines(objective, report.remaining),
    Rung: rungLines,
    Done: () => doneLines(report),
  });
  return `${Array.join(lines, "\n")}\n`;
}

export function formatNextError(error: NextError): string {
  return `✗ next: ${error.error}\n`;
}
