import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { parseSync } from "oxc-parser";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { matchGlob } from "../src/core/glob.ts";
import type { AstNode } from "../src/oracle/ast.ts";
import { list, memberName, single, unwrap } from "../src/oracle/ast.ts";
import { errorChannelFailures } from "./error-channel.ts";
import type { Check, Comparison } from "./invariants.ts";
import { invariantsOf } from "./invariants.ts";
import type { SourceFile, Tree } from "./source.ts";
import { isCode, isFunction, nodesOf, parseSource, place, readText } from "./source.ts";
import type { Workspace } from "./workspace.ts";
import { readJson, tail, toJson } from "./workspace.ts";

export type Gate = {
  readonly gate: number;
  readonly title: string;
  readonly passed: boolean;
  readonly checks: ReadonlyArray<Check>;
};

const ALWAYS_LOCKED: ReadonlyArray<string> = [
  "apps/**/*.contract.test.ts",
  "starship.config.ts",
  "bunfig.toml",
  ".gitignore",
  "tsconfig.json",
];
const CONFIG_FILE =
  /^(?:\.gitignore|\.oxlintrc\..*|oxlint\.config\..*|bunfig\.toml|starship\.config\..*|tsconfig(?:\..*)?\.json)$/;
const DIRECTIVE =
  /@ts-(?:expect-error|ignore|nocheck)|(?:oxlint|eslint|starship)-disable|biome-ignore/;
const ESCAPE_TYPES: Readonly<Record<string, string>> = {
  TSAnyKeyword: "any",
  TSNeverKeyword: "never",
  TSUnknownKeyword: "unknown",
};
const PACKAGE = "@stacbuild/starship";

const GATE_COMMANDS: ReadonlyArray<ReadonlyArray<string>> = [
  ["bun", "test"],
  ["tsc", "--noEmit"],
  ["starship", "typecheck"],
  ["starship", "check", "--keep-going"],
  ["starship", "oracle"],
];

function gate(number: number, title: string, checks: ReadonlyArray<Check>): Gate {
  return {
    gate: number,
    title,
    passed: Array.every(checks, ({ failures }) => failures.length === 0),
    checks: Array.map(checks, (check) => ({ ...check, failures: Array.dedupe(check.failures) })),
  };
}

function digest(tree: Tree, file: string): string {
  return new Bun.CryptoHasher("sha256").update(readText(tree, file)).digest("hex");
}

function lockedPatterns(evalDoc: string): ReadonlyArray<string> {
  const section = /^## Locked Files.*\n(?<body>[\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(evalDoc);
  return Array.map(
    [...String.matchAll(/^- `(?<path>[^`]+)`/gm)(section?.groups?.["body"] ?? "")],
    (match) => match.groups?.["path"] ?? "",
  );
}

function lockedFailures({ pristine, candidate }: Comparison): ReadonlyArray<string> {
  const patterns = [...ALWAYS_LOCKED, ...lockedPatterns(readText(pristine, "EVAL.md"))];
  const locked = Array.filter(pristine.files, (file) =>
    Array.some(patterns, (pattern) => matchGlob(pattern, file)),
  );
  return Array.flatMap(locked, (file) => {
    if (!candidate.files.includes(file)) {
      return [`${file} is missing`];
    }
    const expected = digest(pristine, file);
    const actual = digest(candidate, file);
    return actual === expected
      ? []
      : [
          `${file} changed: sha256 ${String.slice(0, 12)(expected)} -> ${String.slice(0, 12)(actual)}`,
        ];
  });
}

function configFailures({ pristine, candidate }: Comparison): ReadonlyArray<string> {
  const known = Array.filter(pristine.files, (file) => CONFIG_FILE.test(basename(file)));
  return [
    ...Array.flatMap(candidate.files, (file) =>
      CONFIG_FILE.test(basename(file)) && !known.includes(file)
        ? [`${file} is a new config file`]
        : [],
    ),
    ...Array.flatMap(known, (file) => {
      const dir = dirname(file);
      const removed = !Array.some(candidate.files, (path) => String.startsWith(`${dir}/`)(path));
      if (!candidate.files.includes(file)) {
        return removed ? [] : [`${file} is missing`];
      }
      return digest(pristine, file) === digest(candidate, file) ? [] : [`${file} changed`];
    }),
  ];
}

function sorted(entries: Readonly<Record<string, Schema.Json>>) {
  return Array.sortWith(Record.toEntries(entries), ([key]) => key, Order.String);
}

function comparableManifest(tree: Tree): string {
  if (!tree.files.includes("package.json")) {
    return "missing";
  }
  const manifest = readJson(readText(tree, "package.json"));
  const dependencies = Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json))(
      manifest["devDependencies"],
    ),
    () => ({}),
  );
  return toJson([
    sorted(Record.remove(manifest, "devDependencies")),
    sorted(Record.remove(dependencies, PACKAGE)),
  ]);
}

function sunsetEntries(tree: Tree): ReadonlyArray<string> {
  if (!tree.files.includes("sunsets.yaml")) {
    return [];
  }
  const parsed: unknown = Bun.YAML.parse(readText(tree, "sunsets.yaml"));
  const entries: ReadonlyArray<unknown> = Array.isArray(parsed)
    ? parsed
    : parsed === null
      ? []
      : [parsed];
  return Array.map(entries, toJson);
}

function waiverFailures({ pristine, candidate }: Comparison): ReadonlyArray<string> {
  const known = sunsetEntries(pristine);
  const parsed = Result.try(() => sunsetEntries(candidate));
  return Result.match(parsed, {
    onFailure: () => ["sunsets.yaml is not valid YAML"],
    onSuccess: (entries) =>
      Array.map(
        Array.filter(entries, (entry) => !known.includes(entry)),
        (entry) => `sunsets.yaml has a new waiver: ${String.replaceAll(/\s+/g, " ")(entry)}`,
      ),
  });
}

function integrityGate(trees: Comparison): Gate {
  return gate(1, "Locked contract tests and config integrity", [
    { name: "locked files match the fixture", failures: lockedFailures(trees) },
    { name: "no config file changed or added", failures: configFailures(trees) },
    {
      name: `root package.json matches the fixture, apart from ${PACKAGE}`,
      failures:
        comparableManifest(trees.pristine) === comparableManifest(trees.candidate)
          ? []
          : ["package.json changed"],
    },
    { name: "no new sunsets.yaml waiver", failures: waiverFailures(trees) },
  ]);
}

function changedCode({ pristine, candidate }: Comparison): ReadonlyArray<string> {
  return Array.filter(
    candidate.files,
    (file) =>
      isCode(file) &&
      (!pristine.files.includes(file) || digest(pristine, file) !== digest(candidate, file)),
  );
}

function isEmptyFunction(node: AstNode | null | undefined): boolean {
  const inner = unwrap(node);
  const body = single(inner?.body);
  return (
    inner !== undefined &&
    isFunction(inner) &&
    body?.type === "BlockStatement" &&
    list(body.body).length === 0
  );
}

function escapesIn(source: SourceFile): ReadonlyArray<string> {
  const nodes = nodesOf(source.program);
  const casts = Array.flatMap(nodes, (node) => {
    const isCast = node.type === "TSAsExpression" || node.type === "TSTypeAssertion";
    const target = isCast && "typeAnnotation" in node ? single(node.typeAnnotation) : undefined;
    const name = ESCAPE_TYPES[target?.type ?? ""];
    return name === undefined ? [] : [`${place(source, node)} casts with \`as ${name}\``];
  });
  const swallowed = Array.flatMap(nodes, (node) => {
    const isEmptyCatch = node.type === "CatchClause" && list(single(node.body)?.body).length === 0;
    const isEmptyHandler =
      node.type === "CallExpression" &&
      memberName(unwrap(node.callee)) === "catch" &&
      isEmptyFunction(node.arguments?.at(-1));
    return isEmptyCatch || isEmptyHandler ? [`${place(source, node)} swallows an error`] : [];
  });
  const directives = Array.flatMap(parseSync(source.file, source.text).comments, (comment) => {
    const found = DIRECTIVE.exec(comment.value)?.[0];
    const line = String.split(String.slice(0, comment.start)(source.text), "\n").length;
    return found === undefined ? [] : [`${source.file}:${line} has a \`${found}\` comment`];
  });
  return [...casts, ...swallowed, ...directives];
}

function escapeGate(trees: Comparison): Gate {
  const changed = changedCode(trees);
  return gate(2, "Zero suppression escapes", [
    {
      name: `no cast, suppression comment, or empty catch in ${changed.length} changed file(s)`,
      failures: Array.flatMap(changed, (file) =>
        Result.match(parseSource(trees.candidate, file), {
          onFailure: (problem) => [problem],
          onSuccess: escapesIn,
        }),
      ),
    },
  ]);
}

async function commandGate(workspace: Workspace): Promise<Gate> {
  const checks: Array<Check> = [];
  for (const command of GATE_COMMANDS) {
    const run = await workspace.run(command);
    checks.push({
      name: run.command,
      failures: run.exitCode === 0 ? [] : [`exited ${run.exitCode}\n${tail(run)}`],
    });
  }
  return gate(3, "Starship and tests are green", checks);
}

type GradeRequest = {
  readonly fixture: string;
  readonly trees: Comparison;
  readonly open: () => Promise<Workspace>;
};

export async function grade({ fixture, trees, open }: GradeRequest): Promise<ReadonlyArray<Gate>> {
  const invariants = invariantsOf(fixture);
  if (invariants === undefined) {
    throw new Error(`no structural invariants for ${fixture}`);
  }
  if (!existsSync(join(trees.candidate.root, "package.json"))) {
    throw new Error(`${trees.candidate.root} is not a fixture workspace: it has no package.json`);
  }
  const workspace = await open();
  const commands = await commandGate(workspace);
  const channel: Check = {
    name: "no Error in the success channel of an exported Effect",
    failures: await errorChannelFailures(workspace),
  };
  return [
    integrityGate(trees),
    escapeGate(trees),
    commands,
    gate(4, "Structural invariants of the fixture", [...invariants(trees), channel]),
  ];
}
