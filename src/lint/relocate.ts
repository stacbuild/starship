import { realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { OxlintConfig, OxlintOverride } from "./oxlint-types.ts";

const GLOB_META = /[*?[\]{}()!\\]/g;

const PATH_VALUE_FLAGS = new Set([
  "-c",
  "--config",
  "-o",
  "--output-file",
  "--ignore-path",
  "--tsconfig",
  "-p",
  "--project",
  "--stdin-filename",
  "--cwd",
  "--suppressions-location",
  "--rulesdir",
  "--resolve-plugins-relative-to",
  "--print-config",
]);

const PACKAGE_OR_PATH_VALUE_FLAGS = new Set(["--parser", "--plugin"]);

const OTHER_VALUE_FLAGS = new Set([
  "--rule",
  "--explain",
  "--global",
  "--ext",
  "-f",
  "--format",
  "--max-warnings",
  "--fix-type",
  "--parser-options",
  "--native-plugin-rules",
  "--report-unused-disable-directives-severity",
  "--report-unused-inline-configs",
  "--suppress-rule",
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
  "--flag",
  "--cache-file",
  "--cache-location",
  "--cache-strategy",
]);

export const LINT_VALUE_FLAGS: ReadonlySet<string> = new Set([
  ...PATH_VALUE_FLAGS,
  ...PACKAGE_OR_PATH_VALUE_FLAGS,
  ...OTHER_VALUE_FLAGS,
  "--ignore-pattern",
]);

const STDIN_FLAG = /^--stdin(?:=|$)/;

function canonicalPath(path: string): string {
  try {
    return realpathSync(path).replaceAll("\\", "/");
  } catch {
    return resolve(path).replaceAll("\\", "/");
  }
}

export function escapeGlobPath(path: string): string {
  return path.replaceAll(GLOB_META, String.raw`\$&`);
}

function normalizePattern(pattern: string): string {
  return pattern.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function relocateOverrideGlob(pattern: string, root: string): string {
  const negated = pattern.startsWith("!");
  const raw = negated ? pattern.slice(1) : pattern;
  const normalized = normalizePattern(raw);
  const relocated = normalized.startsWith("/")
    ? normalized
    : `${escapeGlobPath(canonicalPath(root).replace(/\/+$/, ""))}/${normalized}`;
  return negated ? `!${relocated}` : relocated;
}

function isRelativeSpec(value: string): boolean {
  return value === "." || value === ".." || value.startsWith("./") || value.startsWith("../");
}

function relocateCliIgnorePattern(pattern: string, canonRoot: string, canonCwd: string): string {
  const cwdRel = relative(canonRoot, canonCwd).replaceAll("\\", "/");
  if (cwdRel === "" || cwdRel === "." || cwdRel === ".." || cwdRel.startsWith("../")) {
    return pattern;
  }
  const negated = pattern.startsWith("!");
  const raw = negated ? pattern.slice(1) : pattern;
  const normalized = raw.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.startsWith("**/")) {
    return pattern;
  }
  const trimmed = normalized.replace(/\/+$/, "");
  const anchored = normalized.startsWith("./") || trimmed.includes("/");
  if (!anchored) {
    return pattern;
  }
  const relocated = `${escapeGlobPath(cwdRel)}/${normalized.replace(/^\.\//, "")}`;
  return negated ? `!${relocated}` : relocated;
}

function toRootRelative(target: string, canonRoot: string, canonCwd: string): string {
  const abs = canonicalPath(resolve(canonCwd, target));
  const rel = relative(canonRoot, abs).replaceAll("\\", "/");
  if (rel === "" || rel === ".") {
    return ".";
  }
  if (rel === ".." || rel.startsWith("../")) {
    return abs;
  }
  return rel;
}

function hasCwdFlag(args: ReadonlyArray<string>): boolean {
  for (const arg of args) {
    if (arg === "--") {
      return false;
    }
    if (arg === "--cwd" || arg.startsWith("--cwd=")) {
      return true;
    }
  }
  return false;
}

export function rewriteArgsForRoot(
  args: ReadonlyArray<string>,
  root: string,
  cwd: string,
): Array<string> {
  const canonRoot = canonicalPath(root);
  const canonCwd = canonicalPath(cwd);
  if (canonRoot === canonCwd) {
    return [...args];
  }
  if (hasCwdFlag(args)) {
    const out: Array<string> = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined) {
        continue;
      }
      if (arg === "--") {
        out.push(...args.slice(i));
        break;
      }
      if (arg === "--cwd") {
        out.push(arg);
        const next = args[++i];
        if (next !== undefined) {
          out.push(toRootRelative(next, canonRoot, canonCwd));
        }
        continue;
      }
      if (arg.startsWith("--cwd=")) {
        const val = arg.slice("--cwd=".length);
        out.push(`--cwd=${toRootRelative(val, canonRoot, canonCwd)}`);
        continue;
      }
      out.push(arg);
    }
    return out;
  }
  const out: Array<string> = [];
  let hasTarget = false;
  let hasStdin = false;
  let hasPrintConfig = false;
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (afterDoubleDash) {
      hasTarget = true;
      out.push(toRootRelative(arg, canonRoot, canonCwd));
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      out.push(arg);
      continue;
    }
    if (STDIN_FLAG.test(arg)) {
      hasStdin = true;
      out.push(arg);
      continue;
    }
    if (arg === "--print-config") {
      hasPrintConfig = true;
      const next = args[i + 1];
      out.push(arg);
      if (next !== undefined && !next.startsWith("-")) {
        out.push(toRootRelative(next, canonRoot, canonCwd));
        i++;
      }
      continue;
    }
    if (arg.startsWith("--print-config=")) {
      hasPrintConfig = true;
      const val = arg.slice("--print-config=".length);
      out.push(`--print-config=${toRootRelative(val, canonRoot, canonCwd)}`);
      continue;
    }
    if (arg === "--ignore-pattern") {
      out.push(arg);
      const next = args[++i];
      if (next !== undefined) {
        out.push(relocateCliIgnorePattern(next, canonRoot, canonCwd));
      }
      continue;
    }
    if (arg.startsWith("--ignore-pattern=")) {
      const val = arg.slice("--ignore-pattern=".length);
      out.push(`--ignore-pattern=${relocateCliIgnorePattern(val, canonRoot, canonCwd)}`);
      continue;
    }
    if (PACKAGE_OR_PATH_VALUE_FLAGS.has(arg)) {
      out.push(arg);
      const next = args[++i];
      if (next !== undefined) {
        out.push(isRelativeSpec(next) ? toRootRelative(next, canonRoot, canonCwd) : next);
      }
      continue;
    }
    if (PATH_VALUE_FLAGS.has(arg)) {
      out.push(arg);
      const next = args[++i];
      if (next !== undefined) {
        out.push(toRootRelative(next, canonRoot, canonCwd));
      }
      continue;
    }
    const eqIndex = arg.indexOf("=");
    if (eqIndex > 0) {
      const flag = arg.slice(0, eqIndex);
      const val = arg.slice(eqIndex + 1);
      if (PATH_VALUE_FLAGS.has(flag)) {
        out.push(`${flag}=${toRootRelative(val, canonRoot, canonCwd)}`);
        continue;
      }
      if (PACKAGE_OR_PATH_VALUE_FLAGS.has(flag)) {
        out.push(`${flag}=${isRelativeSpec(val) ? toRootRelative(val, canonRoot, canonCwd) : val}`);
        continue;
      }
    }
    if (OTHER_VALUE_FLAGS.has(arg)) {
      out.push(arg);
      const next = args[++i];
      if (next !== undefined) {
        out.push(next);
      }
      continue;
    }
    if (arg.startsWith("-")) {
      out.push(arg);
      continue;
    }
    hasTarget = true;
    out.push(toRootRelative(arg, canonRoot, canonCwd));
  }

  if (!hasTarget && !hasStdin && !hasPrintConfig) {
    out.push(toRootRelative(".", canonRoot, canonCwd));
  }
  return out;
}

export type RelocatedOxlintConfig = {
  readonly config: OxlintConfig;
  readonly ignoreFlags: ReadonlyArray<string>;
};

type MutableOxlintConfig = {
  categories?: NonNullable<OxlintConfig["categories"]>;
  env?: NonNullable<OxlintConfig["env"]>;
  ignorePatterns?: NonNullable<OxlintConfig["ignorePatterns"]>;
  jsPlugins?: NonNullable<OxlintConfig["jsPlugins"]>;
  options?: NonNullable<OxlintConfig["options"]>;
  overrides?: NonNullable<OxlintConfig["overrides"]>;
  plugins?: NonNullable<OxlintConfig["plugins"]>;
  rules?: NonNullable<OxlintConfig["rules"]>;
};

function expandIgnorePattern(raw: string): ReadonlyArray<string> {
  const normalized = normalizePattern(raw);
  if (normalized.length === 0) {
    return [];
  }
  const trimmed = normalized.replace(/\/+$/, "");
  if (trimmed.length === 0) {
    return [];
  }
  if (normalized.endsWith("/")) {
    return [`--ignore-pattern=${trimmed}`, `--ignore-pattern=${trimmed}/**`];
  }
  if (trimmed.endsWith("/**")) {
    return [`--ignore-pattern=${trimmed}`];
  }
  const lastSegment = trimmed.split("/").at(-1) ?? "";
  if (/[*?[\]{}]/.test(lastSegment)) {
    return [`--ignore-pattern=${trimmed}`];
  }
  return [`--ignore-pattern=${trimmed}`, `--ignore-pattern=${trimmed}/**`];
}

export function relocateOxlintConfig(config: OxlintConfig, root: string): RelocatedOxlintConfig {
  const ignoreFlags = [
    ...new Set((config.ignorePatterns ?? []).flatMap((pattern) => expandIgnorePattern(pattern))),
  ];
  const relocate = (globs: ReadonlyArray<string>): ReadonlyArray<string> =>
    globs.map((glob) => relocateOverrideGlob(glob, root));
  const overrides = config.overrides?.map((override): OxlintOverride => {
    const moved = { ...override, files: relocate(override.files) };
    return override.excludeFiles === undefined
      ? moved
      : { ...moved, excludeFiles: relocate(override.excludeFiles) };
  });
  const relocated: MutableOxlintConfig = {
    ...config,
    ignorePatterns: [],
  };
  if (overrides !== undefined) {
    relocated.overrides = overrides;
  }
  return {
    config: relocated,
    ignoreFlags,
  };
}
