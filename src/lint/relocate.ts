import { Array, Function, Option, String } from "effect";
import { realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { OxlintConfig, OxlintOverride } from "./oxlint-types.ts";

const GLOB_META = /[*?[\]{}()!\\]/g;

const WINDOWS_SEPARATOR = /\\(?![*?[\]{}()!])/g;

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
    return String.replaceAll("\\", "/")(realpathSync(path));
  } catch {
    return String.replaceAll("\\", "/")(resolve(path));
  }
}

export function escapeGlobPath(path: string): string {
  return String.replaceAll(GLOB_META, globalThis.String.raw`\$&`)(path);
}

function normalizePattern(pattern: string): string {
  return String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(pattern));
}

export const relocateOverrideGlob: {
  (root: string): (pattern: string) => string;
  (pattern: string, root: string): string;
} = Function.dual(2, (pattern: string, root: string): string => {
  const negated = String.startsWith("!")(pattern);
  const raw = negated ? String.slice(1)(pattern) : pattern;
  const normalized = String.replace(/^\.\//, "")(String.replaceAll(WINDOWS_SEPARATOR, "/")(raw));
  const relocated = String.startsWith("/")(normalized)
    ? normalized
    : `${escapeGlobPath(String.replace(/\/+$/, "")(canonicalPath(root)))}/${normalized}`;
  return negated ? `!${relocated}` : relocated;
});

function isRelativeSpec(value: string): boolean {
  return (
    value === "." ||
    value === ".." ||
    String.startsWith("./")(value) ||
    String.startsWith("../")(value)
  );
}

function relocateCliIgnorePattern(pattern: string, canonRoot: string, canonCwd: string): string {
  const cwdRel = String.replaceAll("\\", "/")(relative(canonRoot, canonCwd));
  if (cwdRel === "" || cwdRel === "." || cwdRel === ".." || String.startsWith("../")(cwdRel)) {
    return pattern;
  }
  const negated = String.startsWith("!")(pattern);
  const raw = negated ? String.slice(1)(pattern) : pattern;
  const normalized = String.replaceAll("\\", "/")(raw);
  if (String.startsWith("/")(normalized) || String.startsWith("**/")(normalized)) {
    return pattern;
  }
  const trimmed = String.replace(/\/+$/, "")(normalized);
  const anchored = String.startsWith("./")(normalized) || String.includes("/")(trimmed);
  if (!anchored) {
    return pattern;
  }
  const relocated = `${escapeGlobPath(cwdRel)}/${String.replace(/^\.\//, "")(normalized)}`;
  return negated ? `!${relocated}` : relocated;
}

function toRootRelative(target: string, canonRoot: string, canonCwd: string): string {
  const abs = canonicalPath(resolve(canonCwd, target));
  const rel = String.replaceAll("\\", "/")(relative(canonRoot, abs));
  if (rel === "" || rel === ".") {
    return ".";
  }
  if (rel === ".." || String.startsWith("../")(rel)) {
    return abs;
  }
  return rel;
}

function hasCwdFlag(args: ReadonlyArray<string>): boolean {
  for (const arg of args) {
    if (arg === "--") {
      return false;
    }
    if (arg === "--cwd" || String.startsWith("--cwd=")(arg)) {
      return true;
    }
  }
  return false;
}

export const rewriteArgsForRoot: {
  (root: string, cwd: string): (args: ReadonlyArray<string>) => Array<string>;
  (args: ReadonlyArray<string>, root: string, cwd: string): Array<string>;
} = Function.dual(3, (args: ReadonlyArray<string>, root: string, cwd: string): Array<string> => {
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
      if (String.startsWith("--cwd=")(arg)) {
        const val = String.slice("--cwd=".length)(arg);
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
      if (next !== undefined && !String.startsWith("-")(next)) {
        out.push(toRootRelative(next, canonRoot, canonCwd));
        i++;
      }
      continue;
    }
    if (String.startsWith("--print-config=")(arg)) {
      hasPrintConfig = true;
      const val = String.slice("--print-config=".length)(arg);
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
    if (String.startsWith("--ignore-pattern=")(arg)) {
      const val = String.slice("--ignore-pattern=".length)(arg);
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
    const eqIndex = Option.getOrElse(String.indexOf("=")(arg), () => -1);
    if (eqIndex > 0) {
      const flag = String.slice(0, eqIndex)(arg);
      const val = String.slice(eqIndex + 1)(arg);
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
    if (String.startsWith("-")(arg)) {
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
});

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
  const trimmed = String.replace(/\/+$/, "")(normalized);
  if (trimmed.length === 0) {
    return [];
  }
  if (String.endsWith("/")(normalized)) {
    return [`--ignore-pattern=${trimmed}`, `--ignore-pattern=${trimmed}/**`];
  }
  if (String.endsWith("/**")(trimmed)) {
    return [`--ignore-pattern=${trimmed}`];
  }
  const lastSegment = String.split(trimmed, "/").at(-1) ?? "";
  if (/[*?[\]{}]/.test(lastSegment)) {
    return [`--ignore-pattern=${trimmed}`];
  }
  return [`--ignore-pattern=${trimmed}`, `--ignore-pattern=${trimmed}/**`];
}

export const relocateOxlintConfig: {
  (root: string): (config: OxlintConfig) => RelocatedOxlintConfig;
  (config: OxlintConfig, root: string): RelocatedOxlintConfig;
} = Function.dual(2, (config: OxlintConfig, root: string): RelocatedOxlintConfig => {
  const ignoreFlags = [
    ...new Set(
      Array.flatMap(config.ignorePatterns ?? [], (pattern) => expandIgnorePattern(pattern)),
    ),
  ];
  const relocate = (globs: ReadonlyArray<string>): ReadonlyArray<string> =>
    Array.map(globs, (glob) => relocateOverrideGlob(glob, root));
  const overrides =
    config.overrides === undefined
      ? undefined
      : Array.map(config.overrides, (override): OxlintOverride => {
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
});
