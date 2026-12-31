import { Array } from "effect";
import type { AuthoredMutant } from "@tanstack/oracles/oracle-gaps/authored.mjs";
import { authoredKey } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { escapeControls, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";

const LISTED_NAMES = 10;

export const selectAuthored = ({
  authored,
  only,
}: {
  readonly authored: ReadonlyArray<AuthoredMutant>;
  readonly only: ReadonlySet<string> | undefined;
}): ReadonlyArray<AuthoredMutant> =>
  Array.filter(
    authored,
    ({ id, source }) =>
      only === undefined || only.has(`authored:${id}`) || only.has(authoredKey(source, id)),
  );

export const unknownNames = ({
  only,
  mutants,
  authored,
}: {
  readonly only: ReadonlySet<string> | undefined;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly authored: ReadonlyArray<AuthoredMutant>;
}): ReadonlyArray<string> => {
  const known = new Set<string | undefined>([
    ...Array.flatMap(mutants, ({ id, key }) => [id, key]),
    ...Array.flatMap(authored, ({ id, source }) => [`authored:${id}`, authoredKey(source, id)]),
  ]);
  return Array.filter([...(only ?? [])], (name) => !known.has(name));
};

export const unknownLine = (names: ReadonlyArray<string>): string => {
  const listed = Array.join(Array.map(names.slice(0, LISTED_NAMES), escapeControls), ", ");
  const others = names.length - LISTED_NAMES;
  const more = others > 0 ? `, and ${others} more` : "";
  return streamLine(
    "note",
    `${names.length} of the selected names are no mutant of this run, so it does not judge them: ${listed}${more}`,
  );
};
