import { Array, Option, Schema, String } from "effect";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const Bunfig = Schema.Struct({
  test: Schema.Struct({
    pathIgnorePatterns: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  }),
});

const decodeBunfig = Schema.decodeUnknownOption(Bunfig);

function pathIgnorePatterns(root: string): ReadonlyArray<string> {
  const path = join(root, "bunfig.toml");
  if (!existsSync(path)) {
    return [];
  }
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(path, "utf8"));
    return Option.match(decodeBunfig(parsed), {
      onNone: () => [],
      onSome: ({ test }) => Array.ensure(test.pathIgnorePatterns),
    });
  } catch {
    return [];
  }
}

function pathsTo(path: string): ReadonlyArray<string> {
  const segments = String.split(path, "/");
  return Array.map(segments, (_, index) => Array.join(segments.slice(0, index + 1), "/"));
}

export function bunTestIgnores(root: string): (path: string) => boolean {
  const globs = Array.map(pathIgnorePatterns(root), (pattern) => new Bun.Glob(pattern));
  return (path) =>
    Array.some(pathsTo(path), (candidate) => Array.some(globs, (glob) => glob.match(candidate)));
}
