import { Array, Function, Option, Order, Result, String } from "effect";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { matchGlob } from "../src/core/glob.ts";
import type { AstNode } from "../src/oracle/ast.ts";
import { keyName, memberName, stringValue, unwrap, walk } from "../src/oracle/ast.ts";
import {
  constLookupOf,
  lawFields,
  lawOwnsOf,
  lineOf,
  oraclePropertyCalls,
  parseProgram,
} from "../src/oracle/law-calls.ts";
import { findStaticProperty, staticText } from "../src/oracle/static-text.ts";

const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ".agents",
  ".claude",
  ".git",
  ".starship",
  ".turbo",
  "dist",
  "node_modules",
]);

const CODE_FILE = /\.[cm]?tsx?$/;
const TEST_FILE = /\.(?:test|testkit)\.[cm]?tsx?$/;
const ORACLE_FILE = /\.oracle\.test\.[cm]?tsx?$/;

export type Tree = { readonly root: string; readonly files: ReadonlyArray<string> };

export type Law = {
  readonly file: string;
  readonly id: string;
  readonly statement: string;
  readonly authority: string;
  readonly owns: ReadonlyArray<string>;
};

export type PackageTarget = { readonly name: string; readonly dir: string };

export type SourceFile = {
  readonly file: string;
  readonly text: string;
  readonly program: AstNode;
};

export function readTree(root: string): Tree {
  const collect = (dir: string): ReadonlyArray<string> =>
    Array.flatMap(readdirSync(join(root, dir), { withFileTypes: true }), (entry) => {
      const path = posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        return SKIPPED_DIRS.has(entry.name) ? [] : collect(path);
      }
      return entry.isFile() && entry.name !== ".DS_Store" ? [path] : [];
    });
  return { root, files: Array.sort(collect("."), Order.String) };
}

export const readText: {
  (file: string): (tree: Tree) => string;
  (tree: Tree, file: string): string;
} = Function.dual(2, (tree: Tree, file: string): string =>
  readFileSync(join(tree.root, file), "utf8"),
);

export function isCode(file: string): boolean {
  return CODE_FILE.test(file);
}

export const within: {
  (dir: string): (file: string) => boolean;
  (file: string, dir: string): boolean;
} = Function.dual(2, (file: string, dir: string): boolean => String.startsWith(`${dir}/`)(file));

export const productionFiles: {
  (dir: string): (tree: Tree) => ReadonlyArray<string>;
  (tree: Tree, dir: string): ReadonlyArray<string>;
} = Function.dual(2, (tree: Tree, dir: string): ReadonlyArray<string> =>
  Array.filter(
    tree.files,
    (file) =>
      within(file, dir) &&
      isCode(file) &&
      !TEST_FILE.test(file) &&
      !String.endsWith(".d.ts")(file) &&
      !String.endsWith(".config.ts")(file),
  ),
);

export const parseSource: {
  (file: string): (tree: Tree) => Result.Result<SourceFile, string>;
  (tree: Tree, file: string): Result.Result<SourceFile, string>;
} = Function.dual(2, (tree: Tree, file: string): Result.Result<SourceFile, string> => {
  const text = readText(tree, file);
  const program = parseProgram(join(tree.root, file), text);
  return program === undefined
    ? Result.fail(`${file} does not parse`)
    : Result.succeed({ file, text, program });
});

export function nodesOf(root: AstNode): ReadonlyArray<AstNode> {
  const nodes: Array<AstNode> = [];
  walk(root, (node) => {
    nodes.push(node);
    return true;
  });
  return nodes;
}

export const place: {
  (node: AstNode): (source: SourceFile) => string;
  (source: SourceFile, node: AstNode): string;
} = Function.dual(
  2,
  (source: SourceFile, node: AstNode): string => `${source.file}:${lineOf(source.text, node)}`,
);

export const nodeText: {
  (node: AstNode): (source: SourceFile) => string;
  (source: SourceFile, node: AstNode): string;
} = Function.dual(2, (source: SourceFile, node: AstNode): string =>
  String.slice(node.start ?? 0, node.end ?? 0)(source.text),
);

export function nameOf(node: AstNode): string | undefined {
  if (node.type === "Identifier") {
    return node.name;
  }
  return node.type === "Property" || node.type === "TSPropertySignature"
    ? keyName(node.key)
    : undefined;
}

export function calledName(node: AstNode): string | undefined {
  const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
  return callee?.type === "Identifier" ? callee.name : memberName(callee);
}

export function isFunction(node: AstNode): boolean {
  return (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  );
}

export const moduleReferences: {
  (target: PackageTarget): (source: SourceFile) => ReadonlyArray<string>;
  (source: SourceFile, target: PackageTarget): ReadonlyArray<string>;
} = Function.dual(2, (source: SourceFile, { name, dir }: PackageTarget): ReadonlyArray<string> =>
  Array.flatMap(nodesOf(source.program), (node) => {
    const text =
      node.type === "Literal" || node.type === "TemplateLiteral" ? stringValue(node) : undefined;
    if (text === undefined) {
      return [];
    }
    const named = text === name || String.startsWith(`${name}/`)(text);
    const relative =
      String.startsWith(".")(text) && within(`${posix.join(dirname(source.file), text)}/`, dir);
    return named || relative ? [`${place(source, node)} references ${name}`] : [];
  }),
);

function packageDirOf(tree: Tree, file: string): string {
  let dir = posix.dirname(file);
  while (dir !== "." && !existsSync(join(tree.root, dir, "package.json"))) {
    dir = posix.dirname(dir);
  }
  return dir;
}

function lawsIn(tree: Tree, source: SourceFile): Result.Result<ReadonlyArray<Law>, string> {
  const lookup = constLookupOf(source.program);
  const packageDir = packageDirOf(tree, source.file);
  return Result.all(
    Array.map(oraclePropertyCalls(source.program), (call) =>
      Result.map(lawFields(call, lookup), ({ id, statement }): Law => {
        const law = findStaticProperty(call.arguments?.[0], "law", lookup);
        const authority =
          law.kind === "found" ? findStaticProperty(law.value, "authority", lookup) : law;
        return {
          file: source.file,
          id,
          statement,
          authority: authority.kind === "found" ? (staticText(authority.value, lookup) ?? "") : "",
          owns: Array.map(lawOwnsOf(call, lookup), (entry) => posix.join(packageDir, entry)),
        };
      }),
    ),
  );
}

export const lawsUnder: {
  (dir: string): (tree: Tree) => Result.Result<ReadonlyArray<Law>, string>;
  (tree: Tree, dir: string): Result.Result<ReadonlyArray<Law>, string>;
} = Function.dual(2, (tree: Tree, dir: string): Result.Result<ReadonlyArray<Law>, string> =>
  Result.map(
    Result.all(
      Array.map(
        Array.filter(tree.files, (file) => within(file, dir) && ORACLE_FILE.test(file)),
        (file) => Result.flatMap(parseSource(tree, file), (source) => lawsIn(tree, source)),
      ),
    ),
    Array.flatten,
  ),
);

export const ownsFile: {
  (file: string): (law: Law) => boolean;
  (law: Law, file: string): boolean;
} = Function.dual(2, (law: Law, file: string): boolean =>
  Array.some(law.owns, (entry) => {
    const path = Option.getOrElse(Array.head(String.split(entry, "#")), () => entry);
    return path === file || matchGlob(path, file);
  }),
);
