import { resolve } from "node:path";
import { formatOxlintMessage } from "../../core/index.ts";
import { Array, Schema } from "effect";
import { DATABASE_LINT_RULE_META } from "../database-meta.ts";
import { isProductionFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { isDatabaseValue } from "./io-modules.ts";
import { exportedValues } from "./module-exports.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  owningWorkspace,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const DbReexportOptions = Schema.Struct({
  ...ScopeFields,
  ormPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(DbReexportOptions));

type DatabaseExport = {
  readonly node: AstNode;
  readonly specifier: string;
  readonly names: ReadonlyArray<string>;
};

function databaseExports(
  program: AstNode,
  ormPackages: ReadonlyArray<string>,
): ReadonlyArray<DatabaseExport> {
  const found = Array.flatMap(exportedValues(program), ({ node, exported, from }) =>
    from !== undefined && isDatabaseValue(ormPackages, from)
      ? [{ node, specifier: from.specifier, name: exported ?? "*" }]
      : [],
  );
  return Array.flatMap([...Map.groupBy(found, ({ node }) => node).values()], (statement) =>
    Array.flatMap(
      [...Map.groupBy(statement, ({ specifier }) => specifier)],
      ([specifier, values]) =>
        Array.map(values.slice(0, 1), ({ node }) => ({
          node,
          specifier,
          names: Array.map(values, ({ name }) => name),
        })),
    ),
  );
}

export const noDbReexport: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep database modules out of the exports of every workspace except tooling: no export *, export { ... } from, or export of an imported binding may pass on a value of an ORM, SQL, or database driver module, because its consumers would reach the database without an import that starship/io-imports knows. Type-only exports pass.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          ormPackages: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel =
      options === undefined || !isProductionFile(file)
        ? undefined
        : repoRelative(options.root, file);
    const workspace =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (workspace === undefined || workspace.kind === "tooling") {
      return {};
    }
    return {
      Program(program) {
        for (const { node, specifier, names } of databaseExports(
          program,
          options?.ormPackages ?? [],
        )) {
          const listed = Array.join(
            Array.map(names, (name) => `\`${name}\``),
            ", ",
          );
          context.report({
            node,
            message: formatOxlintMessage(
              `${rel} re-exports ${listed} from the database module "${specifier}", so consumers of ${describeWorkspace(workspace)} reach the database without importing it.`,
              DATABASE_LINT_RULE_META["starship/no-db-reexport"],
            ),
          });
        }
      },
    };
  },
};
