import { Array, Function, Option, Order, Record, String } from "effect";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SunsetLintOverride } from "./evaluate.ts";

const GLOB_META = /[*?[\]{}()!]/g;
const BELOW = "/**";
const GLOB_START = /[*?[{]|^!/;

function escapeGlob(path: string): string {
  return String.replace(GLOB_META, globalThis.String.raw`\$&`)(path);
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

export const isBroadPath: {
  (path: string): (root: string) => boolean;
  (root: string, path: string): boolean;
} = Function.dual(2, (root: string, path: string): boolean => {
  const pattern = String.replaceAll("\\", "/")(path);
  const full = join(root, pattern);
  return (
    String.endsWith("/")(pattern) ||
    isDirectory(full) ||
    (GLOB_START.test(pattern) && !isFile(full))
  );
});

function escapeExistingPath(root: string, pattern: string): string {
  if (escapeGlob(pattern) === pattern) {
    return pattern;
  }
  const segments = String.split(pattern, "/");
  const lengths = Array.makeBy(segments.length, (index) => segments.length - index);
  return Option.match(
    Array.findFirst(lengths, (length) => existsSync(join(root, ...Array.take(segments, length)))),
    {
      onNone: () => pattern,
      onSome: (length) =>
        Array.join(
          [...Array.map(Array.take(segments, length), escapeGlob), ...Array.drop(segments, length)],
          "/",
        ),
    },
  );
}

export const sunsetPathMatcher: {
  (pattern: string): (root: string) => (file: string) => boolean;
  (root: string, pattern: string): (file: string) => boolean;
} = Function.dual(2, (root: string, pattern: string): ((file: string) => boolean) => {
  const glob = new Bun.Glob(pattern);
  const escaped = escapeExistingPath(root, pattern);
  if (escaped === pattern) {
    return (file) => file === pattern || glob.match(file);
  }
  const literal = new Bun.Glob(escaped);
  return (file) => file === pattern || literal.match(file) || glob.match(file);
});

export const lintOverrideFiles: {
  (files: ReadonlyArray<string>): (root: string) => ReadonlyArray<string>;
  (root: string, files: ReadonlyArray<string>): ReadonlyArray<string>;
} = Function.dual(2, (root: string, files: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.flatMap(files, (pattern) =>
    String.endsWith(BELOW)(pattern) && isFile(join(root, String.slice(0, -BELOW.length)(pattern)))
      ? []
      : [escapeExistingPath(root, pattern)],
  ),
);

type RuleGroup = { readonly files: ReadonlyArray<string>; readonly rules: Array<string> };

function sameFiles(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && Array.every(left, (file, index) => file === right[index]);
}

function filesByRule(
  overrides: ReadonlyArray<SunsetLintOverride>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const byRule = new Map<string, Set<string>>();
  for (const { files, rules } of overrides) {
    for (const rule of Record.keys(rules)) {
      const waived = byRule.get(rule) ?? new Set<string>();
      for (const file of files) {
        waived.add(file);
      }
      byRule.set(rule, waived);
    }
  }
  return byRule;
}

export function groupLintOverrides(
  overrides: ReadonlyArray<SunsetLintOverride>,
): ReadonlyArray<SunsetLintOverride> {
  const byRule = filesByRule(overrides);
  const groups: Array<RuleGroup> = [];
  for (const rule of Array.sort([...byRule.keys()], Order.String)) {
    const files = Array.sort([...(byRule.get(rule) ?? [])], Order.String);
    const group = Option.getOrUndefined(
      Array.findFirst(groups, (candidate) => sameFiles(candidate.files, files)),
    );
    if (group === undefined) {
      groups.push({ files, rules: [rule] });
    } else {
      group.rules.push(rule);
    }
  }
  return Array.map(groups, ({ files, rules }) => ({
    files,
    rules: Record.fromEntries(Array.map(rules, (rule) => [rule, "off" as const])),
  }));
}

export const withoutAddedFiles: {
  (
    added: () => ReadonlySet<string>,
  ): (overrides: ReadonlyArray<SunsetLintOverride>) => ReadonlyArray<SunsetLintOverride>;
  (
    overrides: ReadonlyArray<SunsetLintOverride>,
    added: () => ReadonlySet<string>,
  ): ReadonlyArray<SunsetLintOverride>;
} = Function.dual(
  2,
  (
    overrides: ReadonlyArray<SunsetLintOverride>,
    added: () => ReadonlySet<string>,
  ): ReadonlyArray<SunsetLintOverride> => {
    const paths = Array.map(overrides.length === 0 ? [] : [...added()], (file) => ({
      file,
      literal: escapeGlob(file),
    }));
    return paths.length === 0
      ? overrides
      : Array.map(overrides, (override) => {
          const named = new Set(override.files);
          const globs = Array.map(override.files, (pattern) => new Bun.Glob(pattern));
          const excludeFiles = Array.flatMap(paths, ({ file, literal }) =>
            !named.has(literal) && Array.some(globs, (glob) => glob.match(file)) ? [literal] : [],
          );
          return excludeFiles.length === 0 ? override : { ...override, excludeFiles };
        });
  },
);
