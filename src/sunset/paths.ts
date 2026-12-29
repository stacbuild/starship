import { Array, Function, Option, Order, Record, String } from "effect";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { SunsetLintOverride } from "./evaluate.ts";

const GLOB_META = /[*?[\]{}()!]/g;
const BELOW = "/**";

function escapeGlob(path: string): string {
  return String.replace(GLOB_META, globalThis.String.raw`\$&`)(path);
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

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

export function groupLintOverrides(
  overrides: ReadonlyArray<SunsetLintOverride>,
): ReadonlyArray<SunsetLintOverride> {
  const groups = new Map<
    string,
    { readonly files: Set<string>; readonly rules: SunsetLintOverride["rules"] }
  >();
  for (const { files, rules } of overrides) {
    const key = Array.join(Array.sort(Record.keys(rules), Order.String), "\n");
    const group = groups.get(key) ?? { files: new Set<string>(), rules };
    for (const file of files) {
      group.files.add(file);
    }
    groups.set(key, group);
  }
  return Array.map([...groups.values()], ({ files, rules }) => ({ files: [...files], rules }));
}
