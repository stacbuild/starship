import { Array, Option, String } from "effect";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import type { CaseTable } from "./case-table.ts";
import { casesReaching } from "./case-table.ts";

const DECLARATION = /^(?:export )?(?:const|let|var|class|function) (?<name>[\w$]+)/;
const NAME = /[A-Za-z_$][\w$]*/g;
const MOST_HINTS = 12;

type Hints = (mutant: Mutant, file: string, table: CaseTable) => ReadonlyArray<number>;

export const declaredBy = ({ anchor = "" }: Mutant): string | undefined =>
  DECLARATION.exec(anchor)?.groups?.["name"];

const mutantsNaming = (
  mutants: ReadonlyArray<Mutant>,
): ReadonlyMap<string, ReadonlyArray<Mutant>> => {
  const declared = new Set(Array.map(mutants, declaredBy));
  const naming = new Map<string, Array<Mutant>>();
  for (const mutant of mutants) {
    const own = declaredBy(mutant);
    for (const name of new Set(
      mutant.anchor === undefined
        ? []
        : Option.getOrElse(String.match(NAME)(mutant.anchor), () => []),
    )) {
      if (declared.has(name) && name !== own) {
        const known = naming.get(name) ?? [];
        known.push(mutant);
        naming.set(name, known);
      }
    }
  }
  return naming;
};

export const createHints = (mutants: ReadonlyArray<Mutant>): Hints => {
  const known = new Map<string, ReadonlyArray<number>>();
  let naming: ReturnType<typeof mutantsNaming> | undefined;

  const find = (name: string, table: CaseTable): ReadonlyArray<number> => {
    naming ??= mutantsNaming(mutants);
    const found: Array<number> = [];
    const names = [name];
    for (const next of names) {
      for (const mutant of naming.get(next) ?? []) {
        const own = declaredBy(mutant);
        if (casesReaching(table, mutant.number).length > 0) {
          found.push(mutant.number);
        } else if (own !== undefined && !names.includes(own)) {
          names.push(own);
        }
        if (found.length === MOST_HINTS) {
          return found;
        }
      }
    }
    return found;
  };

  return (mutant, file, table) => {
    const name = declaredBy(mutant);
    if (name === undefined) {
      return [];
    }
    const key = `${file} ${name}`;
    const hints = known.get(key) ?? find(name, table);
    known.set(key, hints);
    return hints;
  };
};
