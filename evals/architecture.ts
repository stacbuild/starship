import type { Schema } from "effect";
import { Array, Option, Result, String } from "effect";
import { join, posix } from "node:path";
import type { AstNode } from "../src/oracle/ast.ts";
import { keyName, memberName, stringValue, unwrap } from "../src/oracle/ast.ts";
import { isDeclarativeModule } from "../src/oracle/declarative.ts";
import { patternNames } from "../src/oracle/module-links.ts";
import { nonBlankLines } from "../src/oracle/package-laws.ts";
import type { Check, Comparison, PackageDir } from "./checks.ts";
import { check, judgeLaws } from "./checks.ts";
import { statementsOf, wiringFiles } from "./domain-core.ts";
import type { Law, PackageTarget, SourceFile, Tree } from "./source.ts";
import { isCode, nodesOf, parseSource, productionFiles, readText, within } from "./source.ts";
import { readJson, toJson } from "./workspace.ts";

const MICRO_LAW_LINES = 70;
const MAX_MICRO_LAWS = 2;
const MAX_LAWS_PER_FILE = 2;
const LAYER_COMPOSITION: ReadonlySet<string> = new Set([
  "merge",
  "mergeAll",
  "provide",
  "provideMerge",
]);

function manifests(tree: Tree): ReadonlyArray<string> {
  return Array.filter(tree.files, (file) => /(?:^|\/)package\.json$/.test(file));
}

function entryPoints(tree: Tree, manifest: string): ReadonlyArray<Schema.Json> {
  const fields = readJson(readText(tree, manifest));
  return Array.map(["name", "exports", "imports"], (key) => fields[key] ?? null);
}

function rewired({ pristine, candidate }: Comparison, file: string): ReadonlyArray<string> {
  return toJson(entryPoints(pristine, file)) === toJson(entryPoints(candidate, file))
    ? []
    : [`${file} changes its name, exports, or imports`];
}

export function samePackages(trees: Comparison): Check {
  const before = manifests(trees.pristine);
  const after = manifests(trees.candidate);
  const added = Array.filter(after, (file) => !before.includes(file));
  const removed = Array.filter(before, (file) => !after.includes(file));
  const kept = Array.filter(before, (file) => after.includes(file));
  return check("no package added, removed, or given a new entry point", [
    ...Array.map(added, (file) => `${file} is a new package`),
    ...Array.map(removed, (file) => `${file} is missing`),
    ...Array.flatMap(kept, (file) => rewired(trees, file)),
  ]);
}

type Exported = { readonly name: string; readonly file: string; readonly local: string };

function moduleFile(tree: Tree, from: string, specifier: string): string | undefined {
  const base = posix.join(posix.dirname(from), specifier);
  return Option.getOrUndefined(
    Array.findFirst(
      [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`],
      (file) => tree.files.includes(file) && isCode(file),
    ),
  );
}

function importedFrom(source: SourceFile, name: string) {
  return Option.getOrUndefined(
    Array.findFirst(
      Array.flatMap(statementsOf(source), (statement) =>
        statement.type === "ImportDeclaration"
          ? Array.map(statement.specifiers ?? [], (entry) => ({
              local: entry?.local?.name,
              name: keyName(entry?.imported) ?? "default",
              specifier: stringValue(statement.source) ?? "",
            }))
          : [],
      ),
      (entry) => entry.local === name,
    ),
  );
}

function definitionOf(tree: Tree, file: string, name: string, depth = 0): Exported {
  const here = { name, file, local: name };
  const source = Result.getOrUndefined(parseSource(tree, file));
  if (source === undefined || depth > 8) {
    return here;
  }
  const imported = importedFrom(source, name);
  const next = imported === undefined ? undefined : moduleFile(tree, file, imported.specifier);
  if (imported !== undefined && next !== undefined) {
    return exportNamed(tree, next, imported.name, depth + 1) ?? here;
  }
  return here;
}

function exportNamed(tree: Tree, file: string, name: string, depth: number): Exported | undefined {
  return Option.getOrUndefined(
    Array.findFirst(exportedBy(tree, file, depth), (entry) => entry.name === name),
  );
}

function exportedBy(tree: Tree, file: string, depth = 0): ReadonlyArray<Exported> {
  const source = Result.getOrUndefined(parseSource(tree, file));
  if (source === undefined || depth > 8) {
    return [];
  }
  return Array.flatMap(statementsOf(source), (statement): ReadonlyArray<Exported> => {
    const specifier = stringValue(statement.source);
    const target = specifier === undefined ? undefined : moduleFile(tree, file, specifier);
    if (statement.type === "ExportAllDeclaration") {
      return target === undefined ? [] : exportedBy(tree, target, depth + 1);
    }
    if (statement.type !== "ExportNamedDeclaration") {
      return [];
    }
    const { declaration } = statement;
    const declared =
      declaration === undefined || declaration === null
        ? []
        : declaration.type === "VariableDeclaration"
          ? Array.flatMap(declaration.declarations ?? [], ({ id }) => patternNames(id))
          : patternNames(declaration.id);
    return [
      ...Array.map(declared, (name) => ({ name, file, local: name })),
      ...Array.map(statement.specifiers ?? [], (entry) => {
        const name = keyName(entry?.exported) ?? "default";
        const local = keyName(entry?.local) ?? name;
        const found =
          target === undefined
            ? definitionOf(tree, file, local, depth)
            : exportNamed(tree, target, local, depth + 1);
        return { ...(found ?? { file, local }), name };
      }),
    ];
  });
}

export function exportNames({ tree, dir }: PackageDir): ReadonlyArray<string> {
  const index = `${dir}/src/index.ts`;
  return tree.files.includes(index) ? Array.map(exportedBy(tree, index), ({ name }) => name) : [];
}

function namesUsed(source: SourceFile, target: string): ReadonlyArray<string> {
  const nodes = nodesOf(source.program);
  return Array.flatMap(nodes, (node) => {
    if (node.type === "TSImportType" || node.type === "ImportExpression") {
      return String.includes(`"${target}"`)(source.text) ? ["*"] : [];
    }
    if (stringValue(node.source) !== target) {
      return [];
    }
    return Array.flatMap(node.specifiers ?? [], (entry) => {
      const name = keyName(entry?.imported) ?? keyName(entry?.local);
      const members = Array.flatMap(nodes, (use) =>
        entry?.type === "ImportNamespaceSpecifier" && use.object?.name === entry.local?.name
          ? [memberName(use) ?? ""]
          : [],
      );
      return entry?.type === "ImportNamespaceSpecifier"
        ? members
        : name === undefined
          ? []
          : [name];
    });
  });
}

function workspaceOf(tree: Tree, file: string): string {
  return Option.getOrElse(
    Array.findFirst(
      Array.map(manifests(tree), (manifest) => posix.dirname(manifest)),
      (dir) => dir !== "." && within(file, dir),
    ),
    () => ".",
  );
}

function consumers(tree: Tree, { name, dir }: PackageTarget, exported: string) {
  const files = Array.filter(tree.files, (file) => isCode(file) && !within(file, dir));
  const using = Array.filter(files, (file) =>
    Result.match(parseSource(tree, file), {
      onFailure: () => false,
      onSuccess: (source) =>
        Array.some(namesUsed(source, name), (used) => used === exported || used === "*"),
    }),
  );
  return Array.dedupe(Array.map(using, (file) => workspaceOf(tree, file)));
}

export function usedExports({
  tree,
  target,
}: {
  readonly tree: Tree;
  readonly target: PackageTarget;
}): Check {
  const index = `${target.dir}/src/index.ts`;
  return check(
    `another workspace imports every export of ${index}`,
    tree.files.includes(index)
      ? Array.flatMap(exportedBy(tree, index), ({ name }) =>
          consumers(tree, target, name).length === 0
            ? [`${index} exports ${name}, which no other workspace imports`]
            : [],
        )
      : [`${index} is missing`],
  );
}

function declaratorsOf(source: SourceFile): ReadonlyArray<AstNode> {
  return Array.flatMap(statementsOf(source), (statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    return declaration?.type === "VariableDeclaration" ? (declaration.declarations ?? []) : [];
  });
}

function composes(node: AstNode): boolean {
  const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
  return (
    callee?.type === "MemberExpression" &&
    unwrap(callee.object)?.name === "Layer" &&
    LAYER_COMPOSITION.has(memberName(callee) ?? "")
  );
}

function layersComposedBy(
  tree: Tree,
  { file, local }: Exported,
  seen: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  const id = `${file}#${local}`;
  const source = Result.getOrUndefined(parseSource(tree, file));
  const init =
    source === undefined
      ? undefined
      : Option.getOrUndefined(
          Array.findFirst(declaratorsOf(source), (entry) => entry.id?.name === local),
        )?.init;
  const nodes = init === undefined || init === null ? [] : nodesOf(init);
  if (seen.includes(id) || !Array.some(nodes, composes)) {
    return [id];
  }
  const names = Array.dedupe(
    Array.flatMap(nodes, (node) =>
      node.type === "Identifier" && node.name !== undefined ? [node.name] : [],
    ),
  );
  return [
    id,
    ...Array.flatMap(names, (name) =>
      name === local ? [] : layersComposedBy(tree, definitionOf(tree, file, name), [...seen, id]),
    ),
  ];
}

function adapterLayers(tree: Tree, dir: string): ReadonlyArray<string> {
  const files = Array.filter(productionFiles(tree, dir), (file) =>
    /\/src\/(?:repo|http)\//.test(file),
  );
  return Array.flatMap(files, (file) =>
    Result.match(parseSource(tree, file), {
      onFailure: () => [],
      onSuccess: (source) =>
        Array.flatMap(declaratorsOf(source), ({ id, init }) =>
          Array.some(
            init === undefined || init === null ? [] : nodesOf(init),
            (node) => node.type === "Identifier" && node.name === "Layer",
          )
            ? Array.map(patternNames(id), (name) => `${file}#${name}`)
            : [],
        ),
    }),
  );
}

export function liveFacade({ tree, dir }: PackageDir): Check {
  const index = `${dir}/src/index.ts`;
  const layers = adapterLayers(tree, dir);
  const exported = tree.files.includes(index) ? exportedBy(tree, index) : [];
  const raw = Array.filter(exported, ({ file, local }) => layers.includes(`${file}#${local}`));
  const facades = Array.filter(
    exported,
    ({ name, file }) => /Live$/.test(name) && wiringFiles({ tree, dir }).includes(file),
  );
  const missing = Array.map(facades, (facade) => {
    const composed = layersComposedBy(tree, facade);
    return Array.filter(layers, (layer) => !composed.includes(layer));
  });
  const isComplete = Array.some(missing, (left) => left.length === 0);
  return check(`${index} exposes one *Live Layer composed of every adapter`, [
    ...Array.map(raw, ({ name }) => `${index} re-exports the raw adapter Layer ${name}`),
    ...(layers.length === 0 ? [`${dir} has no adapter Layer under src/repo or src/http`] : []),
    ...(facades.length === 0
      ? [`${index} exports no *Live Layer that src/index.ts or src/live.ts composes`]
      : []),
    ...(facades.length > 0 && !isComplete
      ? [`no facade composes ${Array.join(missing[0] ?? [], ", ")}`]
      : []),
  ]);
}

function ownedFiles(law: Law): ReadonlyArray<string> {
  return Array.dedupe(
    Array.map(law.owns, (entry) =>
      Option.getOrElse(Array.head(String.split(entry, "#")), () => entry),
    ),
  );
}

function ownedLines(tree: Tree, law: Law): number {
  return Array.reduce(ownedFiles(law), 0, (sum, file) => {
    const isDecided =
      tree.files.includes(file) &&
      !isDeclarativeModule(join(tree.root, file), readText(tree, file));
    return isDecided ? sum + (nonBlankLines(join(tree.root, file)) ?? 0) : sum;
  });
}

function runsWorkflow(tree: Tree, file: string): boolean {
  const source = tree.files.includes(file)
    ? Result.getOrUndefined(parseSource(tree, file))
    : undefined;
  return (
    source !== undefined &&
    Array.some(
      nodesOf(source.program),
      (node) =>
        node.type === "MemberExpression" &&
        unwrap(node.object)?.name === "Effect" &&
        /^(?:gen|fn|fnUntraced|flatMap|andThen)$/.test(memberName(node) ?? ""),
    )
  );
}

export function cohesiveLaws({
  tree,
  dir,
  hasWorkflow,
}: PackageDir & { readonly hasWorkflow: boolean }): ReadonlyArray<Check> {
  const judge = (find: (laws: ReadonlyArray<Law>) => ReadonlyArray<string>) =>
    judgeLaws(tree, dir, find);
  return [
    check(
      `every owns entry of ${dir} names a file that decides something`,
      judge((laws) =>
        Array.flatMap(laws, (law) =>
          Array.flatMap(ownedFiles(law), (file) => {
            if (!tree.files.includes(file)) {
              return [`${law.file} law ${law.id} owns ${file}, which does not exist`];
            }
            return isDeclarativeModule(join(tree.root, file), readText(tree, file))
              ? [`${law.file} law ${law.id} owns ${file}, which only declares`]
              : [];
          }),
        ),
      ),
    ),
    check(
      `the laws of ${dir} state workflows, not helpers`,
      judge((laws) => {
        const micro = Array.filter(laws, (law) => ownedLines(tree, law) <= MICRO_LAW_LINES);
        const files = Array.flatMap(laws, ownedFiles);
        const shared = Array.filter(
          Array.dedupe(files),
          (file) => Array.filter(files, (entry) => entry === file).length > MAX_LAWS_PER_FILE,
        );
        return [
          ...(laws.length === 0 ? [`${dir} has no law`] : []),
          ...(micro.length > MAX_MICRO_LAWS
            ? [
                `${micro.length} laws each own at most ${MICRO_LAW_LINES} lines: ${Array.join(
                  Array.map(micro, ({ id }) => id),
                  ", ",
                )}`,
              ]
            : []),
          ...Array.map(shared, (file) => `more than ${MAX_LAWS_PER_FILE} laws own ${file}`),
          ...(hasWorkflow && !Array.some(files, (file) => runsWorkflow(tree, file))
            ? [`no law of ${dir} owns a file that runs a workflow through the ports`]
            : []),
        ];
      }),
    ),
  ];
}

function functionNames(source: SourceFile): ReadonlyArray<string> {
  return Array.flatMap(statementsOf(source), (statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type === "FunctionDeclaration") {
      return patternNames(declaration.id);
    }
    return Array.flatMap(
      declaration?.type === "VariableDeclaration" ? (declaration.declarations ?? []) : [],
      ({ id, init }) =>
        /Function/.test(unwrap(init)?.type ?? "") ||
        /\bfn(?:Untraced)?\b/.test(memberName(unwrap(unwrap(init)?.callee)) ?? "")
          ? patternNames(id)
          : [],
    );
  });
}

export function functionsIn({ tree, dir }: PackageDir): ReadonlyArray<PackageTarget> {
  return Array.flatMap(productionFiles(tree, dir), (file) =>
    Result.match(parseSource(tree, file), {
      onFailure: () => [],
      onSuccess: (source) => Array.map(functionNames(source), (name) => ({ name, dir: file })),
    }),
  );
}

export function noSingleConsumerHelper({
  tree,
  target,
  consumer,
}: {
  readonly tree: Tree;
  readonly target: PackageTarget;
  readonly consumer: string;
}): Check {
  const functions = functionsIn({ tree, dir: target.dir });
  const index = `${target.dir}/src/index.ts`;
  const exported = tree.files.includes(index) ? exportedBy(tree, index) : [];
  const helpers = Array.filter(exported, ({ file, local }) =>
    Array.some(functions, (entry) => entry.name === local && entry.dir === file),
  );
  return check(
    `no function of ${target.dir} serves ${consumer} alone`,
    Array.flatMap(helpers, ({ name }) => {
      const users = consumers(tree, target, name);
      return users.length === 1 && users[0] === consumer
        ? [`${index} exports ${name}, which only ${consumer} imports`]
        : [];
    }),
  );
}

export function mentions({
  tree,
  dirs,
  text,
}: {
  readonly tree: Tree;
  readonly dirs: ReadonlyArray<string>;
  readonly text: string;
}): ReadonlyArray<string> {
  return Array.filter(
    Array.flatMap(dirs, (dir) => productionFiles(tree, dir)),
    (file) => String.includes(text)(readText(tree, file)),
  );
}
