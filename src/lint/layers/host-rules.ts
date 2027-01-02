import { Array, Record } from "effect";
import type { RuleEntry } from "../oxlint-types.ts";
import { isOffLevel, levelOf } from "../rule-entries.ts";
import type { RuleTable } from "./layer.ts";

const TYPE_DEFINITIONS = "starship/consistent-type-definitions";

const NATIVE_TYPE_DEFINITIONS: ReadonlySet<string> = new Set([
  "typescript/consistent-type-definitions",
  "typescript-eslint/consistent-type-definitions",
  "@typescript-eslint/consistent-type-definitions",
]);

const FUNCTION_LINES = "starship/max-lines-per-function";

const NATIVE_FUNCTION_LINES: ReadonlySet<string> = new Set([
  "max-lines-per-function",
  "eslint/max-lines-per-function",
]);

type NamedEntry = readonly [string, RuleEntry];

const prefersInterface = (entry: RuleEntry): boolean =>
  typeof entry === "object" && entry[1] === "interface";

function typeDefinitions(name: string, entry: RuleEntry): ReadonlyArray<NamedEntry> {
  const level = levelOf(entry);
  if (isOffLevel(level)) {
    return [
      [TYPE_DEFINITIONS, level],
      [name, level],
    ];
  }
  return prefersInterface(entry)
    ? [
        [TYPE_DEFINITIONS, "off"],
        [name, entry],
      ]
    : [[TYPE_DEFINITIONS, level]];
}

const mapRules = (
  table: RuleTable,
  map: (name: string, entry: RuleEntry) => ReadonlyArray<NamedEntry>,
): RuleTable =>
  Record.fromEntries(Array.flatMap(Record.toEntries(table), ([name, entry]) => map(name, entry)));

export const hostRules = (table: RuleTable): RuleTable =>
  mapRules(table, (name, entry) =>
    NATIVE_TYPE_DEFINITIONS.has(name) ? typeDefinitions(name, entry) : [[name, entry]],
  );

export const hostOverrideRules = (table: RuleTable): RuleTable =>
  mapRules(hostRules(table), (name, entry) =>
    NATIVE_FUNCTION_LINES.has(name)
      ? [
          [FUNCTION_LINES, "off"],
          [name, entry],
        ]
      : [[name, entry]],
  );
