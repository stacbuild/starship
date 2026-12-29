import { Record, Schema } from "effect";

const NonEmptyString = Schema.String.check(Schema.isMinLength(1));

const KebabId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    toJsonSchema: () => ({ pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" }),
  }),
).annotate({ description: "Unique kebab-case papercut identifier." });

const IsoDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, {
    toJsonSchema: () => ({ pattern: "^\\d{4}-\\d{2}-\\d{2}$", format: "date" }),
  }),
).annotate({ description: "Date the friction was hit (YYYY-MM-DD)." });

export const PapercutArea = Schema.Literals([
  "api",
  "architecture",
  "ci",
  "db",
  "docs",
  "lint",
  "oracle",
  "setup",
  "testing",
  "tooling",
  "other",
]).annotate({ description: "Subsystem category used to group recurring friction during triage." });

export const PapercutEntry = Schema.Struct({
  id: KebabId,
  date: IsoDate,
  area: PapercutArea,
  where: NonEmptyString.annotate({
    description: "Repo-relative file path, package name, or command where friction occurred.",
  }),
  hit: NonEmptyString.annotate({
    description: "One concise sentence describing what went wrong or wasted turns.",
  }),
  suggested_fix: NonEmptyString.annotate({
    description:
      "One concise sentence proposing the structural fix (API, lint rule, doc, or script).",
  }),
});

export const PapercutsFile = Schema.Array(PapercutEntry).annotate({
  title: "Starship Papercuts Ledger",
  description: "Unplanned repository friction captured during work for periodic structural triage.",
});

export type Papercut = typeof PapercutEntry.Type;
export type PapercutAreaValue = typeof PapercutArea.Type;

export function papercutsJsonSchema() {
  const doc = Schema.toJsonSchemaDocument(PapercutsFile, { onExcessProperty: "error" });
  const hasDefs = Record.keys(doc.definitions).length > 0;
  return hasDefs
    ? {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        ...doc.schema,
        $defs: doc.definitions,
      }
    : {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        ...doc.schema,
      };
}
