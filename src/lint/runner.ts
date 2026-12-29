import { Array, Function, Order, String } from "effect";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { GeneratedLintConfig } from "./cache.ts";
import { writeLintConfigCache } from "./cache.ts";
import { createStarshipOxlintConfig } from "./config.ts";
import { doctorProblems } from "./doctor.ts";
import { ignoredPathMatcher, ignorePatternsOf } from "./ignored-files.ts";
import { LINT_VALUE_FLAGS, rewriteArgsForRoot } from "./relocate.ts";
import { isTestFile } from "./test-files.ts";

export type { GeneratedLintConfig } from "./cache.ts";
export { doctorProblems } from "./doctor.ts";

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
    : Array.map(LINT_FLAGS, (flag) => (flag === "--type-aware" ? "--no-type-aware" : flag));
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
    if (String.startsWith("-c")(arg) || arg === "--config" || String.startsWith("--config=")(arg)) {
      return true;
    }
  }
  return false;
}

export const lintDirectoryOf: {
  (cwd: string): (args: ReadonlyArray<string>) => string;
  (args: ReadonlyArray<string>, cwd: string): string;
} = Function.dual(2, (args: ReadonlyArray<string>, cwd: string): string =>
  hasExplicitConfig(args) || findLegacyOxlintConfig(cwd) !== undefined
    ? cwd
    : resolveFallbackRoot(cwd),
);

export function resolveOxlintConfigPath(cwd: string): string {
  return (
    findLegacyOxlintConfig(cwd) ??
    writeLintConfigCache(resolveFallbackRoot(cwd), createStarshipOxlintConfig()).configPath
  );
}

export const withResolvedConfig: {
  (cwd: string, generated?: GeneratedLintConfig): (args: ReadonlyArray<string>) => Array<string>;
  (args: ReadonlyArray<string>, cwd: string, generated?: GeneratedLintConfig): Array<string>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (args: ReadonlyArray<string>, cwd: string, generated?: GeneratedLintConfig): Array<string> => {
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
  },
);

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

export const doctorArgsOf: {
  (typeAware?: boolean): (args: ReadonlyArray<string>) => Array<string>;
  (args: ReadonlyArray<string>, typeAware?: boolean): Array<string>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (args: ReadonlyArray<string>, typeAware: boolean = true): Array<string> => [
    "lint",
    ...lintFlagsOf(typeAware),
    "--doctor",
    "--format=json",
    ...selectionArgsOf(args),
  ],
);

export const listFilesArgsOf: {
  (typeAware?: boolean): (args: ReadonlyArray<string>) => Array<string>;
  (args: ReadonlyArray<string>, typeAware?: boolean): Array<string>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (args: ReadonlyArray<string>, typeAware: boolean = true): Array<string> => [
    "lint",
    ...lintFlagsOf(typeAware),
    "--list-files",
    ...selectionArgsOf(args),
  ],
);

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
    } else if (!String.startsWith("-")(arg)) {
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

export const runnableTestFiles: {
  (
    cwd: string,
    ignorePatterns?: ReadonlyArray<string>,
  ): (targets: ReadonlyArray<string>) => Array<string>;
  (
    targets: ReadonlyArray<string>,
    cwd: string,
    ignorePatterns?: ReadonlyArray<string>,
  ): Array<string>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    targets: ReadonlyArray<string>,
    cwd: string,
    ignorePatterns: ReadonlyArray<string> = [],
  ): Array<string> => {
    const found = new Set<string>();
    const base = canonical(cwd);
    const isIgnored = ignoredPathMatcher(ignorePatterns);
    const addTestFile = (file: string): void => {
      const path = canonical(file);
      const fromBase = String.replaceAll("\\", "/")(relative(base, path));
      if (!isIgnored(fromBase)) {
        found.add(path);
      }
    };
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (String.startsWith(".")(entry.name) || entry.name === "node_modules") {
          continue;
        }
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && isTestFile(entry.name)) {
          addTestFile(full);
        }
      }
    };
    for (const target of targets) {
      const path = resolve(cwd, target);
      const kind = pathKind(path);
      if (kind === "directory") {
        walk(path);
      } else if (kind === "file" && isTestFile(path)) {
        addTestFile(path);
      }
    }
    return Array.sort(
      [...found],
      Order.make<string>((a, b) => String.localeCompare(b)(a)),
    );
  },
);

export const unlintedTestProblems: {
  (listedFiles: string, cwd: string): (testFiles: ReadonlyArray<string>) => Array<string>;
  (testFiles: ReadonlyArray<string>, listedFiles: string, cwd: string): Array<string>;
} = Function.dual(
  3,
  (testFiles: ReadonlyArray<string>, listedFiles: string, cwd: string): Array<string> => {
    const linted = new Set(
      Array.map(
        Array.filter(
          Array.map(String.split(listedFiles, "\n"), (line) => String.trim(line)),
          (line) => line.length > 0,
        ),
        (line) => canonical(line),
      ),
    );
    const missed = Array.filter(testFiles, (file) => !linted.has(file));
    if (missed.length === 0) {
      return [];
    }
    const base = canonical(cwd);
    return [
      `${missed.length} test file(s) that bun test runs are not linted (rename to a lowercase extension or stop ignoring them): ${Array.join(
        Array.map(missed, (file) => relative(base, file)),
        ", ",
      )}`,
    ];
  },
);

const TEXT_FORMATS: ReadonlySet<string> = new Set(["pretty", "stylish", "agent"]);

const FORMAT_FLAG = /^(?:--format(?:=|$)|-f=?)(.*)$/;

const PRINT_FLAG =
  /^(?:--(?:rules|explain|init|print-config|list-files|doctor|inspect-config|version|env-info|help-all|silent)(?:=.*)?|-v)$/;

export function printsPassSummary(args: ReadonlyArray<string>): boolean {
  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);
  return Array.every(flags, (arg, at) => {
    const format = FORMAT_FLAG.exec(arg)?.[1];
    return format === undefined
      ? !PRINT_FLAG.test(arg)
      : TEXT_FORMATS.has(format.length > 0 ? format : (flags[at + 1] ?? ""));
  });
}

export function passSummary(listedFiles: string): string {
  const count = Array.filter(
    String.split(listedFiles, "\n"),
    (line) => String.trim(line).length > 0,
  ).length;
  return `✓ starship lint: ${count} file(s) linted, no errors\n`;
}

function tail(text: string): string {
  return Array.join(String.split(String.trim(text), "\n").slice(-3), " | ");
}

const CONFIG_LOAD_ERROR = /Cannot (?:load|use|read) the configuration file (.+?):?$/m;

export function unloadableConfig(diagnostics: string): string | undefined {
  return CONFIG_LOAD_ERROR.exec(diagnostics)?.[1];
}

const HEAVY_CONFIG_BYTES = 256 * 1024;

function isHeavyConfig(path: string | undefined): boolean {
  return (
    path !== undefined &&
    (statSync(path, { throwIfNoEntry: false })?.size ?? 0) > HEAVY_CONFIG_BYTES
  );
}

type ProbeResult = {
  readonly status: number;
  readonly output: string;
  readonly errors: string;
};

async function probe(command: ReadonlyArray<string>, cwd: string): Promise<ProbeResult> {
  const child = Bun.spawn([...command], { cwd, stdout: "pipe", stderr: "pipe" });
  const [output, errors, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, output, errors };
}

export const runStarshipLint: {
  (
    cwd?: string,
    bun?: string,
    generated?: GeneratedLintConfig,
  ): (args: ReadonlyArray<string>) => Promise<number>;
  (
    args: ReadonlyArray<string>,
    cwd?: string,
    bun?: string,
    generated?: GeneratedLintConfig,
  ): Promise<number>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (
    args: ReadonlyArray<string>,
    cwd: string = process.cwd(),
    bun: string = process.execPath,
    generated?: GeneratedLintConfig,
  ): Promise<number> => {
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
      activeGenerated = writeLintConfigCache(
        resolveFallbackRoot(cwd),
        createStarshipOxlintConfig(),
        {
          allowTempFallback: true,
        },
      );
      ownsFallback = true;
    }
    const explicit = hasExplicitConfig(args);
    const runCwd = !explicit && activeGenerated !== undefined ? activeGenerated.root : cwd;
    const typeAware = explicit || activeGenerated?.typeAware !== false;
    const flags = lintFlagsOf(typeAware);
    const configIgnores = explicit ? [] : ignorePatternsOf(activeGenerated?.ignoreFlags ?? []);
    const effectiveArgs = withResolvedConfig(args, cwd, activeGenerated);
    try {
      if (
        Array.some(
          effectiveArgs,
          (arg) => arg === "--print-config" || String.startsWith("--print-config=")(arg),
        )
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
      const doctoring = probe([bun, ...doctorArgsOf(effectiveArgs, typeAware)], runCwd);
      if (!explicit && isHeavyConfig(activeGenerated?.configPath)) {
        await doctoring;
      }
      const listing = probe([bun, ...listFilesArgsOf(effectiveArgs, typeAware)], runCwd);
      const [status, doctor, listed] = await Promise.all([lint.exited, doctoring, listing]);
      const unloadable = doctor.status === 0 ? undefined : unloadableConfig(doctor.errors);
      if (unloadable !== undefined) {
        process.stderr.write(
          `starship lint: bun lint cannot load ${unloadable}; fix the error it printed above.\n`,
        );
        return status === 0 ? 2 : status;
      }
      const problems = [
        ...(doctor.status === 0
          ? doctorProblems(doctor.output)
          : [`bun lint --doctor exited ${doctor.status}: ${tail(doctor.errors)}`]),
        ...(targets === undefined
          ? []
          : listed.status === 0
            ? unlintedTestProblems(
                runnableTestFiles(targets, runCwd, configIgnores),
                listed.output,
                runCwd,
              )
            : [`bun lint --list-files exited ${listed.status}: ${tail(listed.errors)}`]),
      ];
      if (problems.length === 0) {
        if (status === 0 && listed.status === 0 && printsPassSummary(args)) {
          process.stdout.write(passSummary(listed.output));
        }
        return status;
      }
      process.stderr.write(
        "starship lint: bun lint does not run everything the config asks for:\n" +
          Array.join(
            Array.map(problems, (problem) => `  ${problem}\n`),
            "",
          ) +
          "  Fix the config or file problem listed above.\n",
      );
      return status === 0 ? 2 : status;
    } finally {
      if (ownsFallback) {
        activeGenerated?.cleanup?.();
      }
    }
  },
);
