import { Array, Function, Predicate, String } from "effect";
import { git } from "./baseline.ts";

type AddedFiles = () => ReadonlySet<string>;

const RENAMED = /[RC]/;

function uncommittedAdditions(root: string, prefix: string): ReadonlyArray<string> {
  const { exitCode, out } = git(
    root,
    "--no-optional-locks",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--find-renames",
    "--",
    ".",
  );
  if (exitCode !== 0) {
    return [];
  }
  const added: Array<string> = [];
  const records = String.split(out, "\0");
  for (let index = 0; index < records.length; index++) {
    const record = records[index] ?? "";
    const state = String.slice(0, 2)(record);
    if (RENAMED.test(state)) {
      index++;
    } else if (state === "??" || String.includes("A")(state)) {
      added.push(String.slice(3 + prefix.length)(record));
    }
  }
  return added;
}

function additionsSince(root: string, base: string): ReadonlyArray<string> {
  const { exitCode, out } = git(
    root,
    "diff",
    "--name-only",
    "-z",
    "--diff-filter=A",
    "--find-renames",
    "--relative",
    base,
    "--",
    ".",
  );
  return exitCode === 0 ? Array.filter(String.split(out, "\0"), (file) => file.length > 0) : [];
}

export const addedFiles: {
  (base?: string): (root: string) => AddedFiles;
  (root: string, base: string | undefined): AddedFiles;
} = Function.dual(
  (args) => args.length === 2 && Predicate.isString(args[0]),
  (root: string, base: string | undefined): AddedFiles => {
    let found: ReadonlySet<string> | undefined;
    return () => {
      if (found === undefined) {
        const place = git(root, "rev-parse", "--show-prefix");
        found = new Set(
          place.exitCode === 0
            ? [
                ...uncommittedAdditions(root, place.out),
                ...(base === undefined ? [] : additionsSince(root, base)),
              ]
            : [],
        );
      }
      return found;
    };
  },
);
