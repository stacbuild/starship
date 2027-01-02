import { Array, Function, Schema } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LawClaims } from "./engine/checks.ts";
import { lawOwnsInProgram, parseProgram } from "./law-calls.ts";

export const FreeRider = Schema.Struct({
  file: Schema.String,
  law: Schema.String,
  source: Schema.String,
  reached: Schema.Finite,
});

export type FreeRider = typeof FreeRider.Type;

const FREE_RIDER = "free-rider";

export const lawClaims: {
  (oracleFiles: ReadonlyArray<string>): (directory: string) => ReadonlyArray<LawClaims>;
  (directory: string, oracleFiles: ReadonlyArray<string>): ReadonlyArray<LawClaims>;
} = Function.dual(
  2,
  (directory: string, oracleFiles: ReadonlyArray<string>): ReadonlyArray<LawClaims> =>
    Array.flatMap(oracleFiles, (file) => {
      const path = join(directory, file);
      const program = parseProgram(path, readFileSync(path, "utf8"));
      return program === undefined
        ? []
        : Array.map(lawOwnsInProgram(program), ({ id, owns }) => ({ file, id, owns }));
    }),
);

export const freeRiderGaps = (freeRiders: ReadonlyArray<FreeRider>) =>
  Array.map(freeRiders, ({ file, law, source }) => {
    const id = `${file}#${law}:${source}`;
    return {
      id,
      key: id,
      outcome: FREE_RIDER,
      source,
      line: null,
      original: null,
      replacement: null,
    };
  });

export const freeRiderProblems = (freeRiders: ReadonlyArray<FreeRider>): ReadonlyArray<string> =>
  Array.map(freeRiders, ({ file, law, source, reached }) =>
    reached === 0
      ? `free-rider owns: law "${law}" in ${file} claims ${source} but reaches 0 mutants in it. Remove ${source} from its owns, or add a history whose observations depend on it`
      : `free-rider owns: law "${law}" in ${file} reaches ${reached} mutant(s) in ${source} but kills 0. Remove ${source} from its owns, or observe what it decides`,
  );
