import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { GeneratedLintConfig } from "./cache.ts";
import { writeLintConfigCache } from "./cache.ts";
import { createStarshipOxlintConfig } from "./config.ts";
import { LINT_VALUE_FLAGS, rewriteArgsForRoot } from "./relocate.ts";
import { isTestFile } from "./test-files.ts";

export type { GeneratedLintConfig } from "./cache.ts";

export const MIN_BUN_VERSION = "1.5.0";

export const LINT_FLAGS: ReadonlyArray<string> = [
  "--no-script",
  "--flavor=oxlint",
  "--type-aware",
  "--no-inline-config",
];

export function lintFlagsOf(typeAware: boolean): ReadonlyArray<string> {
  return typeAware
    ? LINT_FLAGS
    : LINT_FLAGS.map((flag) => (flag === "--type-aware" ? "--no-type-aware" : flag));
}

export const LEGACY_OXLINT_CONFIGS: ReadonlyArray<string> = [
  "oxlint.config.ts",
  "oxlint.config.mts",
  "oxlint.config.cts",
  "oxlint.config.js",
  "oxlint.config.mjs",
  "oxlint.config.cjs",
  ".oxlintrc.json",
  ".oxlintrc.jsonc",
];

function resolveFallbackRoot(cwd: string): string {
  let current = resolve(cwd);
  let manifestRoot: string | undefined;
  while (true) {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    if (existsSync(join(current, "package.json"))) {
      manifestRoot = current;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return manifestRoot ?? resolve(cwd);
}

export function findLegacyOxlintConfig(cwd: string): string | undefined {
  let current = resolve(cwd);
  while (true) {
    for (const filename of LEGACY_OXLINT_CONFIGS) {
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
  return undefined;
}

export function bunVersionProblem(version: string): string | undefined {
  return Bun.semver.order(version, MIN_BUN_VERSION) < 0
    ? `Starship needs Bun ${MIN_BUN_VERSION} or later, and this is Bun ${version}; run \`bun upgrade\``
    : undefined;
}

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

export function lintDirectoryOf(args: ReadonlyArray<string>, cwd: string): string {
  return hasExplicitConfig(args) || findLegacyOxlintConfig(cwd) !== undefined
    ? cwd
    : resolveFallbackRoot(cwd);
}

export function resolveOxlintConfigPath(cwd: string): string {
  return (
    findLegacyOxlintConfig(cwd) ??
    writeLintConfigCache(resolveFallbackRoot(cwd), createStarshipOxlintConfig()).configPath
  );
}

export function withResolvedConfig(
  args: ReadonlyArray<string>,
  cwd: string,
  generated?: GeneratedLintConfig,
): Array<string> {
  if (hasExplicitConfig(args)) {
    return [...args];
  }
  if (generated !== undefined) {
    const rewritten = rewriteArgsForRoot(args, generated.root, cwd);
    return ["-c", generated.configPath, ...generated.ignoreFlags, ...rewritten];
  }
  const legacy = findLegacyOxlintConfig(cwd);
  if (legacy !== undefined) {
    return ["-c", legacy, ...args];
  }
  const fallback = writeLintConfigCache(resolveFallbackRoot(cwd), createStarshipOxlintConfig());
  const rewritten = rewriteArgsForRoot(args, fallback.root, cwd);
  return ["-c", fallback.configPath, ...fallback.ignoreFlags, ...rewritten];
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

export function doctorArgsOf(args: ReadonlyArray<string>, typeAware = true): Array<string> {
  return ["lint", ...lintFlagsOf(typeAware), "--doctor", "--format=json", ...selectionArgsOf(args)];
}

export function listFilesArgsOf(args: ReadonlyArray<string>, typeAware = true): Array<string> {
  return ["lint", ...lintFlagsOf(typeAware), "--list-files", ...selectionArgsOf(args)];
}

const PARTIAL_SELECTION = /^(?:--stdin|--staged|--changed)(?:=|$)/;

export function lintTargetsOf(args: ReadonlyArray<string>): ReadonlyArray<string> | undefined {
  const targets: Array<string> = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (afterDoubleDash) {
      targets.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (PARTIAL_SELECTION.test(arg)) {
      return undefined;
    }
    if (LINT_VALUE_FLAGS.has(arg)) {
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

const TEXT_FORMATS: ReadonlySet<string> = new Set(["pretty", "stylish", "agent"]);

const FORMAT_FLAG = /^(?:--format(?:=|$)|-f=?)(.*)$/;

const PRINT_FLAG =
  /^(?:--(?:rules|explain|init|print-config|list-files|doctor|inspect-config|version|env-info|help-all|silent)(?:=.*)?|-v)$/;

export function printsPassSummary(args: ReadonlyArray<string>): boolean {
  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);
  return flags.every((arg, at) => {
    const format = FORMAT_FLAG.exec(arg)?.[1];
    return format === undefined
      ? !PRINT_FLAG.test(arg)
      : TEXT_FORMATS.has(format.length > 0 ? format : (flags[at + 1] ?? ""));
  });
}

export function passSummary(listedFiles: string): string {
  const count = listedFiles.split("\n").filter((line) => line.trim().length > 0).length;
  return `✓ starship lint: ${count} file(s) linted, no errors\n`;
}

function tail(text: string): string {
  return text.trim().split("\n").slice(-3).join(" | ");
}

const CONFIG_LOAD_ERROR = /Cannot (?:load|use|read) the configuration file (.+?):?$/m;

export function unloadableConfig(diagnostics: string): string | undefined {
  return CONFIG_LOAD_ERROR.exec(diagnostics)?.[1];
}

export async function runStarshipLint(
  args: ReadonlyArray<string>,
  cwd = process.cwd(),
  bun = process.execPath,
  generated?: GeneratedLintConfig,
): Promise<number> {
  const unsupported = bunVersionProblem(Bun.version);
  if (unsupported !== undefined) {
    process.stderr.write(`starship lint: ${unsupported}\n`);
    return 2;
  }
  let activeGenerated = generated;
  let ownsFallback = false;
  if (
    !hasExplicitConfig(args) &&
    activeGenerated === undefined &&
    findLegacyOxlintConfig(cwd) === undefined
  ) {
    activeGenerated = writeLintConfigCache(resolveFallbackRoot(cwd), createStarshipOxlintConfig(), {
      allowTempFallback: true,
    });
    ownsFallback = true;
  }
  const explicit = hasExplicitConfig(args);
  const runCwd = !explicit && activeGenerated !== undefined ? activeGenerated.root : cwd;
  const typeAware = explicit || activeGenerated?.typeAware !== false;
  const flags = lintFlagsOf(typeAware);
  const effectiveArgs = withResolvedConfig(args, cwd, activeGenerated);
  try {
    if (
      effectiveArgs.some((arg) => arg === "--print-config" || arg.startsWith("--print-config="))
    ) {
      const printed = Bun.spawn([bun, "lint", ...flags, ...effectiveArgs], {
        cwd: runCwd,
        stdout: "inherit",
        stderr: "inherit",
      });
      return await printed.exited;
    }
    const targets = lintTargetsOf(effectiveArgs);
    const lint = Bun.spawn([bun, "lint", ...flags, "--all", ...effectiveArgs], {
      cwd: runCwd,
      stdout: "inherit",
      stderr: "inherit",
    });
    const doctor = Bun.spawn([bun, ...doctorArgsOf(effectiveArgs, typeAware)], {
      cwd: runCwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const listed = Bun.spawn([bun, ...listFilesArgsOf(effectiveArgs, typeAware)], {
      cwd: runCwd,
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
          ? unlintedTestProblems(runnableTestFiles(targets, runCwd), listedFiles, runCwd)
          : [`bun lint --list-files exited ${listedStatus}: ${tail(listedErrors)}`]),
    ];
    if (problems.length === 0) {
      if (status === 0 && listedStatus === 0 && printsPassSummary(args)) {
        process.stdout.write(passSummary(listedFiles));
      }
      return status;
    }
    process.stderr.write(
      "starship lint: bun lint does not run everything the config asks for:\n" +
        problems.map((problem) => `  ${problem}\n`).join("") +
        "  Fix the config or file problem listed above.\n",
    );
    return status === 0 ? 2 : status;
  } finally {
    if (ownsFallback) {
      activeGenerated?.cleanup?.();
    }
  }
}
