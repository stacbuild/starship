import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { Array, Function, Option, Schema, String } from "effect";
import { parseSync } from "oxc-parser";
import type { RuleMeta } from "../../core/index.ts";
import { formatOxlintMessage } from "../../core/index.ts";
import { isContractFile, isProductionFile } from "../test-files.ts";
import type { RuleContext, RuleDefinition } from "./ast.ts";
import { isAstNode } from "./branches.ts";
import { programBody } from "./exported-functions.ts";
import { scanIo } from "./io-modules.ts";
import { scanOf } from "./known-scans.ts";
import { isTypeStatement } from "./parser-tests.ts";
import { ResolvablePackage, resolveModuleTargets } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";
import { rejectedExports } from "./schema-exports.ts";
import type { Kind } from "./schema-values.ts";

const SchemaWorkspace = Schema.Struct({
  ...ScopeFields.workspaces.value.fields,
  sharedSchemas: Schema.optionalKey(Schema.Boolean),
});

type SchemaWorkspace = typeof SchemaWorkspace.Type;

const SchemaModuleOptions = Schema.Struct({
  ...ScopeFields,
  workspaces: Schema.Array(SchemaWorkspace),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

type SchemaModuleOptions = typeof SchemaModuleOptions.Type;

const optionsOf = cachedOptions(Schema.decodeUnknownOption(SchemaModuleOptions));

const OPTIONS_SCHEMA = [
  {
    type: "object",
    properties: {
      ...SCOPE_SCHEMA_PROPERTIES,
      packages: { type: "array", items: { type: "object" } },
    },
    additionalProperties: false,
  },
];

type SchemaRuleMeta = {
  readonly "starship/schema-module-only": RuleMeta;
  readonly "starship/require-schema-tests": RuleMeta;
};

export const SCHEMA_MODULE_RULE_META: SchemaRuleMeta = {
  "starship/schema-module-only": {
    id: "starship/schema-module-only",
    why: "No oracle owns src/schemas/** of a shared package that declares shared: { schemas: true }, so a business function exported there goes unchecked. The rest of the package builds on those schemas, so an import back into it, a type included, makes the two depend on each other.",
    ways: [
      {
        safety: "safe",
        text: "Export the curried runner, `export const decodeFee = Schema.decodeUnknownOption(Fee)`, instead of a function that calls it.",
      },
      {
        safety: "care",
        text: "Move a business function, a service, a Layer, or an Effect out of src/schemas/ into the core of the shared package, where an oracle owns it, and import the schema there.",
      },
      {
        safety: "care",
        text: "Keep a function that only a schema needs private, and pass it to Schema.makeFilter, SchemaTransformation.transform, or SchemaGetter.",
      },
      {
        safety: "care",
        text: "Move a schema or constant that src/schemas/ imports from the core into src/schemas/, and import it from both sides.",
      },
    ],
    example: {
      finding: "src/schemas/fee.ts: export const feeOf = (cents: number) => cents * 0.03",
      fixed:
        "src/schemas/fee.ts exports the Fee schema, src/fee.ts exports feeOf, and an oracle owns src/fee.ts",
    },
  },
  "starship/require-schema-tests": {
    id: "starship/require-schema-tests",
    why: "No oracle owns src/schemas/** of a shared package that declares shared: { schemas: true }, so contract tests there are the only check that each schema accepts and rejects the right input.",
    ways: [
      {
        safety: "care",
        text: "Add a *.contract.test.ts file under src/schemas/ that imports the schema, decodes valid input, and expects invalid input to fail.",
      },
      {
        safety: "care",
        text: "Import the schema file from a contract test under src/schemas/ that exists, directly or through a testkit or an index file.",
      },
      { safety: "care", text: "Delete the schema when nothing uses it." },
    ],
    example: {
      finding: "src/schemas/fee.ts exports Fee, and no contract test under src/schemas/ loads it",
      fixed:
        'src/schemas/fee.contract.test.ts imports Fee from "./fee.ts" and decodes a valid and an invalid fee',
    },
  },
};

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

const SCHEMAS_DIR = "src/schemas";

const isInSchemas = (path: string): boolean =>
  path === SCHEMAS_DIR || String.startsWith(`${SCHEMAS_DIR}/`)(path);

export const isSharedSchemaPath: {
  (fileRelative: string): (workspace: Pick<SchemaWorkspace, "kind" | "sharedSchemas">) => boolean;
  (workspace: Pick<SchemaWorkspace, "kind" | "sharedSchemas">, fileRelative: string): boolean;
} = Function.dual(
  2,
  (
    { kind, sharedSchemas }: Pick<SchemaWorkspace, "kind" | "sharedSchemas">,
    fileRelative: string,
  ): boolean =>
    kind === "shared" &&
    sharedSchemas === true &&
    String.startsWith(`${SCHEMAS_DIR}/`)(fileRelative),
);

type SchemaFile = {
  readonly options: SchemaModuleOptions;
  readonly workspace: SchemaWorkspace;
  readonly file: string;
  readonly rel: string;
};

function schemaFile(context: RuleContext): SchemaFile | undefined {
  const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
  const file = resolve(context.filename);
  const rel =
    options === undefined || !isProductionFile(file) ? undefined : repoRelative(options.root, file);
  const workspace =
    options === undefined || rel === undefined
      ? undefined
      : owningWorkspace(options.workspaces, rel);
  return options !== undefined &&
    rel !== undefined &&
    workspace !== undefined &&
    isSharedSchemaPath(workspace, packageRelative(workspace, rel))
    ? { options, workspace, file, rel }
    : undefined;
}

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true;

function moduleFiles(
  { root, packages = [] }: SchemaModuleOptions,
  fromFile: string,
  specifier: string,
): ReadonlyArray<string> {
  return Array.filter(
    Array.flatMap(resolveModuleTargets(fromFile, specifier, packages, root), (candidates) => {
      const target = Option.getOrUndefined(Array.findFirst(candidates, isFile)) ?? candidates[0];
      return target === undefined ? [] : [target];
    }),
    (target) => repoRelative(root, target) !== undefined,
  );
}

function ownPath(
  { root, workspaces }: SchemaModuleOptions,
  workspace: SchemaWorkspace,
  path: string,
): string | undefined {
  const rel = repoRelative(root, path);
  return rel !== undefined && owningWorkspace(workspaces, rel) === workspace
    ? packageRelative(workspace, rel)
    : undefined;
}

const DECLARATION_FILE = /\.d\.[cm]?ts$/i;

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i;

function holdsTypesOnly(path: string): boolean {
  if (DECLARATION_FILE.test(path) || !SCRIPT_FILE.test(path) || !isFile(path)) {
    return DECLARATION_FILE.test(path);
  }
  const program: unknown = parseSync(path, readFileSync(path, "utf8")).program;
  return isAstNode(program) && Array.every(programBody(program), isTypeStatement);
}

function coreTarget(
  { options, workspace, file }: SchemaFile,
  specifier: string,
): string | undefined {
  const own = Array.filter(
    moduleFiles(options, file, specifier),
    (target) => ownPath(options, workspace, target) !== undefined,
  );
  const reachesSchemas = Array.some(own, (target) =>
    isInSchemas(ownPath(options, workspace, target) ?? ""),
  );
  const core = reachesSchemas
    ? undefined
    : Option.getOrUndefined(Array.findFirst(own, (target) => !holdsTypesOnly(target)));
  return core === undefined ? undefined : repoRelative(options.root, core);
}

const originIn =
  ({ options, workspace, file }: SchemaFile) =>
  (specifier: string): Kind | undefined => {
    const targets = moduleFiles(options, file, specifier);
    if (Array.some(targets, (path) => ownPath(options, workspace, path) !== undefined)) {
      return "sibling";
    }
    return targets.length > 0 ? "imported" : undefined;
  };

export const schemaModuleOnly: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow production files under src/schemas/** of a shared workspace that declares shared: { schemas: true } to export only types, re-exports, schemas, arrow functions that return a schema, curried Schema runners such as Schema.decodeUnknownOption(Fee), and plain constants, and to import from their own workspace only src/schemas/** and files that hold only types. Type-only imports count. A file that declares only types passes, private helper functions pass, and a schema class may add get message and static schema values but no method.",
    },
    schema: OPTIONS_SCHEMA,
  },
  create(context) {
    const source = schemaFile(context);
    if (source === undefined) {
      return {};
    }
    const { rel, workspace } = source;
    const meta = SCHEMA_MODULE_RULE_META["starship/schema-module-only"];
    return {
      Program(program) {
        if (Array.every(programBody(program), isTypeStatement)) {
          return;
        }
        for (const { node, name, detail } of rejectedExports(program, originIn(source))) {
          context.report({
            node,
            message: formatOxlintMessage(
              `${rel} exports \`${name}\`, ${detail}; src/schemas/** of ${describeWorkspace(workspace)} exports only schemas, schema combinators and runners, and plain constants.`,
              meta,
            ),
          });
        }
        for (const { node, specifier } of scanIo(program).modules) {
          const core = coreTarget(source, specifier);
          if (core !== undefined) {
            context.report({
              node,
              message: formatOxlintMessage(
                `${rel} imports ${core}; src/schemas/** of ${describeWorkspace(workspace)} imports nothing else of its own package except files that hold only types, and a type-only import counts too.`,
                meta,
              ),
            });
          }
        }
      },
    };
  },
};

function schemaContractTests(
  { root }: SchemaModuleOptions,
  { dir }: SchemaWorkspace,
): ReadonlyArray<string> {
  const schemas = resolve(root, dir, SCHEMAS_DIR);
  return Array.flatMap(readdirSync(schemas, { recursive: true, encoding: "utf8" }), (file) =>
    isContractFile(file) && !String.includes("node_modules")(file) ? [join(schemas, file)] : [],
  );
}

function reachedByTests(
  options: SchemaModuleOptions,
  workspace: SchemaWorkspace,
): ReadonlySet<string> {
  const files = new Set(schemaContractTests(options, workspace));
  for (const file of files) {
    for (const { typeOnly, specifier } of scanOf(file)?.modules ?? []) {
      for (const target of typeOnly ? [] : moduleFiles(options, file, specifier)) {
        if (ownPath(options, workspace, target) !== undefined) {
          files.add(target);
        }
      }
    }
  }
  return new Set(
    Array.flatMap([...files], (file) => {
      const rel = repoRelative(options.root, file);
      return rel === undefined ? [] : [rel];
    }),
  );
}

const knownReach = new WeakMap<SchemaWorkspace, ReadonlySet<string>>();

function isReachedByTests({ options, workspace, rel }: SchemaFile): boolean {
  if (knownReach.get(workspace)?.has(rel) === true) {
    return true;
  }
  const reached = reachedByTests(options, workspace);
  knownReach.set(workspace, reached);
  return reached.has(rel);
}

export const requireSchemaTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a *.contract.test.* file under src/schemas/** to import every production file under src/schemas/** of a shared workspace that declares shared: { schemas: true }, directly or through testkits and other modules of the package. A file that declares only types passes, and so does every file of any other workspace.",
    },
    schema: OPTIONS_SCHEMA,
  },
  create(context) {
    const source = schemaFile(context);
    if (source === undefined) {
      return {};
    }
    return {
      Program(program) {
        if (Array.every(programBody(program), isTypeStatement) || isReachedByTests(source)) {
          return;
        }
        context.report({
          loc: FILE_START,
          message: formatOxlintMessage(
            `No *.contract.test.* file under src/schemas/ imports ${source.rel}; ${describeWorkspace(source.workspace)} declares shared: { schemas: true }, so no oracle owns src/schemas/** and a contract test there has to cover each schema.`,
            SCHEMA_MODULE_RULE_META["starship/require-schema-tests"],
          ),
        });
      },
    };
  },
};
