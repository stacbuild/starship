import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Array, Schema, String } from "effect";
import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isContractFile, isProductionFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { programBody } from "./exported-functions.ts";
import { scanOf } from "./known-scans.ts";
import { isTypeStatement } from "./parser-tests.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isDomainReadPath,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const ReadTestOptions = Schema.Struct({
  ...ScopeFields,
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

type ReadTestOptions = typeof ReadTestOptions.Type;

type Workspace = ReadTestOptions["workspaces"][number];

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ReadTestOptions));

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

const TEST_DIRS: ReadonlyArray<string> = ["src/reads", "src/repo"];

function readContractTests({ root }: ReadTestOptions, { dir }: Workspace): ReadonlyArray<string> {
  return Array.flatMap(TEST_DIRS, (tests) => {
    const base = resolve(root, dir, tests);
    const files = existsSync(base) ? readdirSync(base, { recursive: true, encoding: "utf8" }) : [];
    return Array.flatMap(files, (file) =>
      isContractFile(file) && !String.includes("node_modules")(file) ? [join(base, file)] : [],
    );
  });
}

function reachedByTests(options: ReadTestOptions, workspace: Workspace): ReadonlySet<string> {
  const ownFile = (path: string): string | undefined => {
    const rel = repoRelative(options.root, path);
    return rel !== undefined && owningWorkspace(options.workspaces, rel) === workspace
      ? rel
      : undefined;
  };
  const files = new Set(readContractTests(options, workspace));
  for (const file of files) {
    for (const { typeOnly, specifier } of scanOf(file)?.modules ?? []) {
      for (const target of typeOnly ? [] : repositoryTargets(options, file, specifier)) {
        if (ownFile(target) !== undefined) {
          files.add(target);
        }
      }
    }
  }
  return new Set(
    Array.flatMap([...files], (file) => {
      const rel = ownFile(file);
      return rel === undefined ? [] : [rel];
    }),
  );
}

const knownReach = new WeakMap<Workspace, ReadonlySet<string>>();

function isReachedByTests(options: ReadTestOptions, workspace: Workspace, rel: string): boolean {
  if (knownReach.get(workspace)?.has(rel) === true) {
    return true;
  }
  const reached = reachedByTests(options, workspace);
  knownReach.set(workspace, reached);
  return reached.has(rel);
}

export const requireReadTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a *.contract.test.* file under src/reads/** or src/repo/** to import every production file under src/reads/** of a domain workspace that declares domain: { reads: true }, directly or through testkits and other modules of the package. A file that declares only types passes, and so does every file of any other workspace.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          packages: { type: "array", items: { type: "object" } },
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
    if (
      options === undefined ||
      rel === undefined ||
      workspace === undefined ||
      !isDomainReadPath(workspace, packageRelative(workspace, rel))
    ) {
      return {};
    }
    return {
      Program(node) {
        if (
          Array.every(programBody(node), isTypeStatement) ||
          isReachedByTests(options, workspace, rel)
        ) {
          return;
        }
        context.report({
          loc: FILE_START,
          message: formatOxlintMessage(
            `No *.contract.test.* file under src/reads/ or src/repo/ imports ${rel}; ${describeWorkspace(workspace)} declares domain: { reads: true }, so no oracle owns src/reads/** and a contract test has to cover each read model.`,
            LINT_RULE_META["starship/require-read-tests"],
          ),
        });
      },
    };
  },
};
