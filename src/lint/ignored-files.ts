import { Array, Option, String } from "effect";

type IgnoreRule = { readonly glob: Bun.Glob; readonly ignores: boolean };

const IGNORE_FLAG = "--ignore-pattern=";

function ignoreRuleOf(pattern: string): IgnoreRule {
  const ignores = !String.startsWith("!")(pattern);
  const raw = ignores ? pattern : String.slice(1)(pattern);
  const anchored = String.includes("/")(raw);
  const path = String.replace(/^\//, "")(raw);
  return { glob: new Bun.Glob(anchored ? path : `**/${path}`), ignores };
}

function pathsTo(path: string): ReadonlyArray<string> {
  const segments = String.split(path, "/");
  return Array.map(segments, (_, index) => Array.join(segments.slice(0, index + 1), "/"));
}

export function ignorePatternsOf(flags: ReadonlyArray<string>): ReadonlyArray<string> {
  return Array.flatMap(flags, (flag) =>
    String.startsWith(IGNORE_FLAG)(flag) ? [String.slice(IGNORE_FLAG.length)(flag)] : [],
  );
}

export function ignoredPathMatcher(patterns: ReadonlyArray<string>): (path: string) => boolean {
  const rules = Array.map(patterns, ignoreRuleOf);
  return (path) =>
    Array.some(pathsTo(path), (candidate) =>
      Option.exists(
        Array.findLast(rules, ({ glob }) => glob.match(candidate)),
        ({ ignores }) => ignores,
      ),
    );
}
