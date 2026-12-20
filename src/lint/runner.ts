import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isTestFile } from "./test-files.ts";

export const MIN_BUN_VERSION = "1.5.0";

export const LINT_FLAGS: ReadonlyArray<string> = [
  "--no-script",
  "--flavor=oxlint",
  "--type-aware",
  "--no-inline-config",
];

const CONFIG_FILENAMES = [
  "oxlint.config.ts",
  "oxlint.config.mts",
  "oxlint.config.mjs",
  "oxlint.config.js",
  ".oxlintrc.json",
  ".oxlintrc.jsonc",
] as const;

const DEFAULT_CONFIG_PATH = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/lint/default-config"),
);

export function bunVersionProblem(version: string): string | undefined {
  return Bun.semver.order(version, MIN_BUN_VERSION) < 0
    ? `bun lint is built into Bun ${MIN_BUN_VERSION} and later, and this is Bun ${version}; run \`bun upgrade\``
    : undefined;
}

type DoctorReport = {
  readonly config: {
    readonly path: string | null;
    readonly kind: string;
    readonly ignored: string | null;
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
  return new Map(Object.entries(value));
}

function parseDoctorReport(raw: string): DoctorReport | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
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
  if (
    (typeof pathVal !== "string" && pathVal !== null) ||
    typeof kindVal !== "string" ||
    (typeof ignoredVal !== "string" && ignoredVal !== null)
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
    config: { path: pathVal, kind: kindVal, ignored: ignoredVal },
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
  for (const [extension, count] of Object.entries(doctor.files.not_linted)) {
    if (count > 0) {
      problems.push(`${count} ${extension} file(s) cannot be linted`);
    }
  }
  for (const { rule, reason } of doctor.rules.not_run) {
    problems.push(`${rule} does not run (${reason.replaceAll("_", " ")})`);
  }
  return problems;
}

const REPORT_VALUES = new Set([
  "-f",
  "--format",
  "-o",
  "--output-file",
  "--max-warnings",
  "--fix-type",
]);

const REPORT_FLAGS = new Set([
  "--quiet",
  "--all",
  "--list-files",
  "--color",
  "--no-color",
  "--timing",
]);

const REPORT_PREFIX = /^(?:--format=|--output-file=|--max-warnings=|--fix-type=|-f\S|-o\S|--fix)/;

export function hasExplicitConfig(args: ReadonlyArray<string>): boolean {
  for (const arg of args) {
    if (arg.startsWith("-c") || arg === "--config" || arg.startsWith("--config=")) {
      return true;
    }
  }
  return false;
}

export function resolveOxlintConfigPath(cwd: string): string {
  let current = resolve(cwd);
  while (true) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = join(current, filename);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    if (existsSync(join(current, ".git"))) {
      break;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return DEFAULT_CONFIG_PATH;
}

export function withResolvedConfig(args: ReadonlyArray<string>, cwd: string): Array<string> {
  if (hasExplicitConfig(args)) {
    return [...args];
  }
  return ["-c", resolveOxlintConfigPath(cwd), ...args];
}

function selectionArgsOf(args: ReadonlyArray<string>): Array<string> {
  const kept: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (REPORT_VALUES.has(arg)) {
      i++;
    } else if (!REPORT_FLAGS.has(arg) && !REPORT_PREFIX.test(arg)) {
      kept.push(arg);
    }
  }
  return kept;
}

export function doctorArgsOf(args: ReadonlyArray<string>): Array<string> {
  return ["lint", ...LINT_FLAGS, "--doctor", "--format=json", ...selectionArgsOf(args)];
}

export function listFilesArgsOf(args: ReadonlyArray<string>): Array<string> {
  return ["lint", ...LINT_FLAGS, "--list-files", ...selectionArgsOf(args)];
}

const VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "--rule",
  "--explain",
  "--global",
  "--print-config",
  "--ignore-pattern",
  "--ignore-path",
  "--ext",
  "--stdin-filename",
  "--cwd",
  "-f",
  "--format",
  "-o",
  "--output-file",
  "--max-warnings",
  "--fix-type",
  "--tsconfig",
  "-p",
  "--project",
  "--parser-options",
  "--parser",
  "--plugin",
  "--native-plugin-rules",
  "--report-unused-disable-directives-severity",
  "--report-unused-inline-configs",
  "--suppress-rule",
  "--suppressions-location",
  "--threads",
  "--concurrency",
  "-A",
  "--allow",
  "-W",
  "--warn",
  "-D",
  "--deny",
  "--flavor",
  "--env",
  "--rulesdir",
  "--resolve-plugins-relative-to",
]);

const PARTIAL_SELECTION = /^(?:--stdin|--staged|--changed)(?:=|$)/;

export function lintTargetsOf(args: ReadonlyArray<string>): ReadonlyArray<string> | undefined {
  const targets: Array<string> = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (PARTIAL_SELECTION.test(arg)) {
      return undefined;
    }
    if (VALUE_FLAGS.has(arg)) {
      i++;
    } else if (!arg.startsWith("-")) {
      targets.push(arg);
    }
  }
  return targets.length === 0 ? ["."] : targets;
}

function pathKind(path: string): "file" | "directory" | undefined {
  try {
    const stats = statSync(path, { throwIfNoEntry: false });
    if (stats === undefined) {
      return undefined;
    }
    return stats.isDirectory() ? "directory" : "file";
  } catch {
    return undefined;
  }
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function runnableTestFiles(targets: ReadonlyArray<string>, cwd: string): Array<string> {
  const found = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && isTestFile(entry.name)) {
        found.add(canonical(full));
      }
    }
  };
  for (const target of targets) {
    const path = resolve(cwd, target);
    const kind = pathKind(path);
    if (kind === "directory") {
      walk(path);
    } else if (kind === "file" && isTestFile(path)) {
      found.add(canonical(path));
    }
  }
  return [...found].toSorted((a, b) => a.localeCompare(b));
}

export function unlintedTestProblems(
  testFiles: ReadonlyArray<string>,
  listedFiles: string,
  cwd: string,
): Array<string> {
  const linted = new Set(
    listedFiles
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => canonical(line)),
  );
  const missed = testFiles.filter((file) => !linted.has(file));
  if (missed.length === 0) {
    return [];
  }
  const base = canonical(cwd);
  return [
    `${missed.length} test file(s) that bun test runs are not linted (rename to a lowercase extension or stop ignoring them): ${missed
      .map((file) => relative(base, file))
      .join(", ")}`,
  ];
}

function tail(text: string): string {
  return text.trim().split("\n").slice(-3).join(" | ");
}

const CONFIG_LOAD_ERROR = /Cannot load the configuration file (.+?):?$/m;

export function unloadableConfig(diagnostics: string): string | undefined {
  return CONFIG_LOAD_ERROR.exec(diagnostics)?.[1];
}

export async function runStarshipLint(
  args: ReadonlyArray<string>,
  cwd = process.cwd(),
  bun = process.execPath,
): Promise<number> {
  const unsupported = bunVersionProblem(Bun.version);
  if (unsupported !== undefined) {
    process.stderr.write(`starship lint: ${unsupported}\n`);
    return 2;
  }
  const effectiveArgs = withResolvedConfig(args, cwd);
  const targets = lintTargetsOf(effectiveArgs);
  const lint = Bun.spawn([bun, "lint", ...LINT_FLAGS, "--all", ...effectiveArgs], {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  });
  const doctor = Bun.spawn([bun, ...doctorArgsOf(effectiveArgs)], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const listed = Bun.spawn([bun, ...listFilesArgsOf(effectiveArgs)], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, report, diagnostics, doctorStatus, listedFiles, listedErrors, listedStatus] =
    await Promise.all([
      lint.exited,
      new Response(doctor.stdout).text(),
      new Response(doctor.stderr).text(),
      doctor.exited,
      new Response(listed.stdout).text(),
      new Response(listed.stderr).text(),
      listed.exited,
    ]);
  const unloadable = doctorStatus === 0 ? undefined : unloadableConfig(diagnostics);
  if (unloadable !== undefined) {
    process.stderr.write(
      `starship lint: bun lint cannot load ${unloadable}; fix the error it printed above.\n`,
    );
    return status === 0 ? 2 : status;
  }
  const problems = [
    ...(doctorStatus === 0
      ? doctorProblems(report)
      : [`bun lint --doctor exited ${doctorStatus}: ${tail(diagnostics)}`]),
    ...(targets === undefined
      ? []
      : listedStatus === 0
        ? unlintedTestProblems(runnableTestFiles(targets, cwd), listedFiles, cwd)
        : [`bun lint --list-files exited ${listedStatus}: ${tail(listedErrors)}`]),
  ];
  if (problems.length === 0) {
    return status;
  }
  process.stderr.write(
    "starship lint: bun lint does not run everything the config asks for:\n" +
      problems.map((problem) => `  ${problem}\n`).join("") +
      "  Fix or remove the unsupported rule/file in your Oxlint config.\n",
  );
  return status === 0 ? 2 : status;
}
