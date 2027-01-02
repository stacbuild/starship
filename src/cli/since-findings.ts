import { Array, Function, Option, Result, Schema, String } from "effect";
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

export const fromNext: {
  (arg1: NextFinding): (step: CheckStep) => SinceFinding;
  (step: CheckStep, arg1: NextFinding): SinceFinding;
} = Function.dual(
  2,
  (step: CheckStep, { rule, group, scope, sample }: NextFinding): SinceFinding => ({
    step,
    rule,
    group,
    file: sample.file,
    line: sample.line,
    message: sample.message,
    workspace: scope.workspace,
  }),
);

type Lines = (file: string) => ReadonlyArray<string>;

function linesOf(textOf: TreeFindings["textOf"]): Lines {
  const files = new Map<string, ReadonlyArray<string>>();
  return (file) => {
    const known =
      files.get(file) ??
      Array.map(String.split(textOf(file) ?? "", "\n"), (line) => String.trim(line));
    files.set(file, known);
    return known;
  };
}

function placeKey(roots: ReadonlyArray<string>, finding: SinceFinding): string {
  const inRepo = (text: string): string =>
    Array.reduce(roots, text, (current, root) => String.replaceAll(`${root}/`, "")(current));
  return Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([
      finding.step,
      finding.rule ?? "",
      inRepo(finding.group),
      inRepo(finding.file ?? ""),
      String.replaceAll(LOOSE_NUMBER, "#")(inRepo(finding.message)),
    ]),
  );
}

function take(
  pool: Map<string, Array<string | undefined>>,
  key: string,
  matches: (text: string | undefined) => boolean,
): boolean {
  const left = pool.get(key) ?? [];
  const at = Option.getOrElse(Array.findFirstIndex(left, matches), () => -1);
  if (at < 0) {
    return false;
  }
  left.splice(at, 1);
  return true;
}

export const labelFindings: {
  (base: TreeFindings): (current: TreeFindings) => LabeledFindings;
  (current: TreeFindings, base: TreeFindings): LabeledFindings;
} = Function.dual(2, (current: TreeFindings, base: TreeFindings): LabeledFindings => {
  const currentLines = linesOf(current.textOf);
  const baseLines = linesOf(base.textOf);
  const lineText = (lines: Lines, { file, line }: SinceFinding): string | undefined =>
    file === undefined || line === undefined ? undefined : lines(file)[line - 1];

  const pool = new Map<string, Array<string | undefined>>();
  for (const finding of base.findings) {
    const key = placeKey(base.roots, finding);
    pool.set(key, [...(pool.get(key) ?? []), lineText(baseLines, finding)]);
  }
  const keyed = Array.map(current.findings, (finding) => ({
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
    fresh: Array.filter(current.findings, (finding) => !inherited.has(finding)),
    inherited: Array.filter(current.findings, (finding) => inherited.has(finding)),
  };
});
