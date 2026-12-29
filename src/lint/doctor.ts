import { Array, Record, Result, Schema, String } from "effect";

type DoctorReport = {
  readonly config: {
    readonly path: string | null;
    readonly kind: string;
    readonly ignored: string | null;
    readonly bunfig: string | null;
  };
  readonly files: {
    readonly not_linted: Readonly<Record<string, number>>;
  };
  readonly rules: {
    readonly not_run: ReadonlyArray<{ readonly rule: string; readonly reason: string }>;
  };
};

function objectEntries(value: unknown): ReadonlyMap<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return new Map(Record.toEntries(value));
}

function parseDoctorReport(raw: string): DoctorReport | undefined {
  let parsed: unknown;
  try {
    parsed = Result.getOrThrow(Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(raw));
  } catch {
    return undefined;
  }
  const root = objectEntries(parsed);
  const config = objectEntries(root?.get("config"));
  const files = objectEntries(root?.get("files"));
  const rules = objectEntries(root?.get("rules"));
  if (root === undefined || config === undefined || files === undefined || rules === undefined) {
    return undefined;
  }
  const pathVal = config.get("path");
  const kindVal = config.get("kind");
  const ignoredVal = config.get("ignored");
  const bunfigVal = config.get("bunfig");
  if (
    (typeof pathVal !== "string" && pathVal !== null) ||
    typeof kindVal !== "string" ||
    (typeof ignoredVal !== "string" && ignoredVal !== null) ||
    (bunfigVal !== undefined && typeof bunfigVal !== "string" && bunfigVal !== null)
  ) {
    return undefined;
  }
  const notLintedRaw = objectEntries(files.get("not_linted"));
  if (notLintedRaw === undefined) {
    return undefined;
  }
  const notLinted: Record<string, number> = {};
  for (const [ext, count] of notLintedRaw) {
    if (typeof count === "number") {
      notLinted[ext] = count;
    }
  }
  const rawNotRun = rules.get("not_run");
  if (!Array.isArray(rawNotRun)) {
    return undefined;
  }
  const notRun: Array<{ readonly rule: string; readonly reason: string }> = [];
  for (const item of rawNotRun) {
    const entry = objectEntries(item);
    const rule = entry?.get("rule");
    const reason = entry?.get("reason");
    if (typeof rule === "string" && typeof reason === "string") {
      notRun.push({ rule, reason });
    }
  }
  return {
    config: { path: pathVal, kind: kindVal, ignored: ignoredVal, bunfig: bunfigVal ?? null },
    files: { not_linted: notLinted },
    rules: { not_run: notRun },
  };
}

export function doctorProblems(report: string): Array<string> {
  const doctor = parseDoctorReport(report);
  if (doctor === undefined) {
    return ["bun lint --doctor printed no valid JSON report"];
  }
  const problems: Array<string> = [];
  if (doctor.config.kind !== "oxlint" || doctor.config.path === null) {
    problems.push(`expected an Oxlint config, found ${doctor.config.path ?? "none"}`);
  }
  if (doctor.config.ignored !== null) {
    problems.push(`the config ${doctor.config.ignored} is ignored`);
  }
  if (doctor.config.bunfig !== null) {
    problems.push(
      `bunfig ${doctor.config.bunfig} overrides the Starship lint config; remove its [lint] section`,
    );
  }
  for (const [extension, count] of Record.toEntries(doctor.files.not_linted)) {
    if (count > 0) {
      problems.push(`${count} ${extension} file(s) cannot be linted`);
    }
  }
  for (const { rule, reason } of doctor.rules.not_run) {
    problems.push(`${rule} does not run (${String.replaceAll("_", " ")(reason)})`);
  }
  return problems;
}
