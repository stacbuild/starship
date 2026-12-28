import type { NextFinding } from "../core/index.ts";
import type { CheckStep } from "./check-args.ts";

export type SinceFinding = {
  readonly step: CheckStep;
  readonly rule: string | undefined;
  readonly group: string;
  readonly file: string | undefined;
  readonly line: number | undefined;
  readonly message: string;
  readonly workspace?: string | undefined;
};

export type TreeFindings = {
  readonly roots: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<SinceFinding>;
  readonly textOf: (file: string) => string | undefined;
};

export type LabeledFindings = {
  readonly fresh: ReadonlyArray<SinceFinding>;
  readonly inherited: ReadonlyArray<SinceFinding>;
};

const LOOSE_NUMBER = /(?<![\w.-])\d+(?![\w-])/g;

export function fromNext(
  step: CheckStep,
  { rule, group, scope, sample }: NextFinding,
): SinceFinding {
  return {
    step,
    rule,
    group,
    file: sample.file,
    line: sample.line,
    message: sample.message,
    workspace: scope.workspace,
  };
}

type Lines = (file: string) => ReadonlyArray<string>;

function linesOf(textOf: TreeFindings["textOf"]): Lines {
  const files = new Map<string, ReadonlyArray<string>>();
  return (file) => {
    const known = files.get(file) ?? (textOf(file) ?? "").split("\n").map((line) => line.trim());
    files.set(file, known);
    return known;
  };
}

function placeKey(roots: ReadonlyArray<string>, finding: SinceFinding): string {
  const inRepo = (text: string): string =>
    roots.reduce((current, root) => current.replaceAll(`${root}/`, ""), text);
  return JSON.stringify([
    finding.step,
    finding.rule ?? "",
    inRepo(finding.group),
    inRepo(finding.file ?? ""),
    inRepo(finding.message).replaceAll(LOOSE_NUMBER, "#"),
  ]);
}

function take(
  pool: Map<string, Array<string | undefined>>,
  key: string,
  matches: (text: string | undefined) => boolean,
): boolean {
  const left = pool.get(key) ?? [];
  const at = left.findIndex(matches);
  if (at < 0) {
    return false;
  }
  left.splice(at, 1);
  return true;
}

export function labelFindings(current: TreeFindings, base: TreeFindings): LabeledFindings {
  const currentLines = linesOf(current.textOf);
  const baseLines = linesOf(base.textOf);
  const lineText = (lines: Lines, { file, line }: SinceFinding): string | undefined =>
    file === undefined || line === undefined ? undefined : lines(file)[line - 1];

  const pool = new Map<string, Array<string | undefined>>();
  for (const finding of base.findings) {
    const key = placeKey(base.roots, finding);
    pool.set(key, [...(pool.get(key) ?? []), lineText(baseLines, finding)]);
  }
  const keyed = current.findings.map((finding) => ({
    finding,
    key: placeKey(current.roots, finding),
    text: lineText(currentLines, finding),
  }));
  const inherited = new Set<SinceFinding>();
  for (const { finding, key, text } of keyed) {
    if (take(pool, key, (other) => other === text)) {
      inherited.add(finding);
    }
  }
  for (const { finding, key, text } of keyed) {
    const isOldLine =
      text === undefined || (finding.file !== undefined && baseLines(finding.file).includes(text));
    if (!inherited.has(finding) && isOldLine && take(pool, key, () => true)) {
      inherited.add(finding);
    }
  }
  return {
    fresh: current.findings.filter((finding) => !inherited.has(finding)),
    inherited: current.findings.filter((finding) => inherited.has(finding)),
  };
}
