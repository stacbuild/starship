import { Array, Order } from "effect";
import { readFileSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { digestOf, sha256 } from "./digests.ts";
import { starshipPackageRoot } from "./engine/build.ts";
import { ownedSources } from "./owns.ts";
import type { PackageInputs } from "./package-inputs.ts";
import { isWithin } from "./package-inputs.ts";

export type FileInputs = {
  readonly file: string;
  readonly key: string;
  readonly files: ReadonlyArray<string>;
};

type FileInputsRequest = {
  readonly root: string;
  readonly directory: string;
  readonly oracleFiles: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
  readonly inputs: PackageInputs;
};

const COMPUTED_LOAD =
  /\bcreateRequire\b|\b(?:import|require)\s*\((?!\s*(?:"[^"\n]*"|'[^'\n]*'|`[^`$]*`)\s*[,)])/;

const closureOf = (
  starts: ReadonlyArray<string>,
  imports: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyArray<string> | undefined => {
  const reached = new Set(starts);
  for (const path of reached) {
    const next = imports.get(path);
    if (next === undefined) {
      return undefined;
    }
    for (const imported of next) {
      reached.add(imported);
    }
  }
  return Array.sort([...reached], Order.String);
};

const loadsComputedPath = (path: string): boolean => {
  try {
    return COMPUTED_LOAD.test(readFileSync(path, "utf8"));
  } catch {
    return true;
  }
};

export const fileInputsOf = ({
  root: givenRoot,
  directory: givenDirectory,
  oracleFiles,
  sources,
  inputs: { parts, run },
}: FileInputsRequest): ReadonlyArray<FileInputs> => {
  const root = realpathSync(givenRoot);
  const directory = realpathSync(givenDirectory);
  const starshipRoot = starshipPackageRoot();
  const isOwn = (path: string): boolean => isWithin(path, root) || !isWithin(path, starshipRoot);
  const mutated = new Set(Array.map(sources, (source) => join(directory, source)));
  const computed = new Map<string, boolean>();
  const digests = new Map<string, string>();
  const isComputed = (path: string): boolean => {
    const known = computed.get(path) ?? loadsComputedPath(path);
    computed.set(path, known);
    return known;
  };
  const describe = (path: string): string => {
    const digest = digests.get(path) ?? digestOf(path);
    digests.set(path, digest);
    return `${relative(root, path)} ${digest} ${mutated.has(path) ? "mutated" : ""}`;
  };
  const ownClosureOf = (starts: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
    const files = closureOf(starts, run.imports);
    return files === undefined ? undefined : Array.filter(files, isOwn);
  };
  return Array.flatMap(oracleFiles, (file) => {
    const starts = Array.map([file, ...ownedSources(directory, [file])], (each) =>
      join(directory, each),
    );
    const files = ownClosureOf(starts);
    return files === undefined || Array.some(files, isComputed)
      ? []
      : [
          {
            file,
            files,
            key: sha256(
              relative(root, directory),
              file,
              parts.engine,
              parts.dependencies,
              parts.config,
              parts.settings,
              parts.env,
              ...Array.map(files, describe),
            ),
          },
        ];
  });
};
