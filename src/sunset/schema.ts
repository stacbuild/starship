import { Record, Schema } from "effect";

const NonEmptyString = Schema.String.check(Schema.isMinLength(1));

const KebabId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    toJsonSchema: () => ({ pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" }),
  }),
).annotate({ description: "Unique kebab-case sunset identifier." });

const IsoDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, {
    toJsonSchema: () => ({ pattern: "^\\d{4}-\\d{2}-\\d{2}$", format: "date" }),
  }),
).annotate({ description: "ISO calendar date (YYYY-MM-DD)." });

export const SemverTrigger = Schema.Struct({
  kind: Schema.Literal("semver"),
  package: NonEmptyString.annotate({
    description: "Package name (or `bun`) resolved from installed packages or root packageManager.",
  }),
  condition: NonEmptyString.annotate({
    description: "Semver range that triggers retirement when satisfied.",
  }),
}).annotate({ description: "Retire once a pinned package version satisfies the semver range." });

export const CommandTrigger = Schema.Struct({
  kind: Schema.Literal("command"),
  run: NonEmptyString.annotate({
    description: "Shell command that exits 0 when ready to retire and exits 1 while pending.",
  }),
}).annotate({ description: "Retire once a verification command exits 0." });

export const StateTrigger = Schema.Struct({
  kind: Schema.Literal("state"),
  check: NonEmptyString.annotate({
    description: "Human-verifiable external or operational condition.",
  }),
}).annotate({ description: "Retire once an external or operational state is reached." });

export const SunsetTrigger = Schema.Union([SemverTrigger, CommandTrigger, StateTrigger]);

const ManifestPath = NonEmptyString.annotate({
  description:
    "Repo-relative path of the depending or importing workspace's package.json; must also be listed in `paths`.",
});

export const DagDependencyField = Schema.Literals([
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "devDependencies",
]).annotate({ description: "package.json dependency field that declares the edge." });

export const DagEdgeWaiver = Schema.Struct({
  manifest: ManifestPath,
  dependency: NonEmptyString.annotate({
    description: "Exact name of the workspace package the manifest depends on.",
  }),
  field: DagDependencyField,
}).annotate({
  description:
    "One workspace dependency edge that `starship check` and `starship dag` report as a warning instead of a failure while this entry is active.",
});

export const ImportWaiver = Schema.Struct({
  manifest: ManifestPath,
  specifier: NonEmptyString.annotate({
    description: "Exact module specifier (package name plus subpath) the workspace may import.",
  }),
}).annotate({
  description:
    "One import that `starship/boundary-imports` lets the workspace make while this entry exists.",
});

const LINT_RULE = /^(?:[@a-z0-9][a-z0-9@:._-]*(?:\/[a-z0-9][a-z0-9:._-]*)*\/)?[a-z0-9][a-z0-9-]*$/;

export const LintWaiver = Schema.Struct({
  rule: Schema.String.check(
    Schema.isPattern(LINT_RULE, { toJsonSchema: () => ({ pattern: LINT_RULE.source }) }),
  ).annotate({
    description:
      "Full Oxlint rule name, plugin prefix included (for example `starship/boundary-imports` or `no-console`), or a check rule that waivers cover (for example `starship/dead-file`, `starship/context`, or `starship/tsconfig-effect-plugin`).",
  }),
  path: NonEmptyString.annotate({
    description:
      "Repo-relative file path, directory, or glob the rule is switched off for; must match at least one file and be covered by `paths`.",
  }),
}).annotate({
  description: "One lint rule switched off for one path while this entry exists.",
});

export const OwnershipWaiver = Schema.Struct({
  path: NonEmptyString.annotate({
    description:
      "Repo-relative file path, directory, or glob excluded from strict oracle ownership while this entry exists; must match at least one file and be covered by `paths`.",
  }),
}).annotate({
  description:
    "One path that `starship oracle` leaves out of strict ownership while this entry exists.",
});

export type DagEdgeWaiver = typeof DagEdgeWaiver.Type;
export type ImportWaiver = typeof ImportWaiver.Type;
export type LintWaiver = typeof LintWaiver.Type;
export type OwnershipWaiver = typeof OwnershipWaiver.Type;

const BaseFields = {
  id: KebabId,
  paths: Schema.Array(NonEmptyString).check(Schema.isMinLength(1)).annotate({
    description:
      "Repo-relative file paths, directories, or globs; every pattern must match at least one file.",
  }),
  reason: NonEmptyString.annotate({
    description: "Concise factual reason why this temporary workaround exists.",
  }),
  remove: NonEmptyString.annotate({
    description: "Exact cleanup instructions once the trigger fires.",
  }),
  owner: NonEmptyString.annotate({
    description: "Human owner responsible for retiring or explicitly renewing this entry.",
  }),
  quarantine: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "When true, lint blocks any new imports of these paths.",
    }),
  ),
  waiveDagEdges: Schema.optionalKey(
    Schema.Array(DagEdgeWaiver).check(Schema.isMinLength(1)).annotate({
      description: "Exact workspace dependency edges this workaround keeps until it retires.",
    }),
  ),
  waiveImports: Schema.optionalKey(
    Schema.Array(ImportWaiver).check(Schema.isMinLength(1)).annotate({
      description: "Exact imports this workaround keeps until it retires.",
    }),
  ),
  waiveLint: Schema.optionalKey(
    Schema.Array(LintWaiver).check(Schema.isMinLength(1)).annotate({
      description:
        "Lint rules this workaround switches off for exact paths until it retires; the host's Oxlint config spreads them into `overrides` via `sunsetLintOverrides`.",
    }),
  ),
  waiveOwnership: Schema.optionalKey(
    Schema.Array(OwnershipWaiver).check(Schema.isMinLength(1)).annotate({
      description:
        "Paths of shared, domain, or vendor packages that strict oracle ownership skips until this workaround retires; `starship oracle` reads them via `sunsetOwnershipWaivers`.",
    }),
  ),
};

const SemverSunsetEntry = Schema.Struct({
  ...BaseFields,
  trigger: SemverTrigger,
  expires: Schema.optionalKey(
    IsoDate.annotate({
      description: "Optional hard review deadline (YYYY-MM-DD) for semver-triggered entries.",
    }),
  ),
});

const ExpiringSunsetEntry = Schema.Struct({
  ...BaseFields,
  trigger: Schema.Union([CommandTrigger, StateTrigger]),
  expires: IsoDate.annotate({
    description: "Hard review deadline (YYYY-MM-DD); required for `state` and `command` triggers.",
  }),
});

export const SunsetEntry = Schema.Union([SemverSunsetEntry, ExpiringSunsetEntry]);

export const SunsetsFile = Schema.Array(SunsetEntry).annotate({
  title: "Starship Sunsets Ledger",
  description: "Planned temporary scaffolding and workarounds with explicit retirement triggers.",
});

export type Sunset = typeof SunsetEntry.Type;

export function sunsetsJsonSchema() {
  const doc = Schema.toJsonSchemaDocument(SunsetsFile, { onExcessProperty: "error" });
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
