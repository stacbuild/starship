import { Array, Function, Result } from "effect";
import type { AstNode } from "../src/oracle/ast.ts";
import type { Law, SourceFile, Tree } from "./source.ts";
import { lawsUnder, nodesOf, parseSource, place } from "./source.ts";

export type Check = { readonly name: string; readonly failures: ReadonlyArray<string> };

export type PackageDir = { readonly tree: Tree; readonly dir: string };

export type Comparison = { readonly pristine: Tree; readonly candidate: Tree };

export const LOOPS: ReadonlySet<string> = new Set([
  "DoWhileStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "WhileStatement",
]);

export const BRANCHES: ReadonlySet<string> = new Set([
  "ConditionalExpression",
  "IfStatement",
  "LogicalExpression",
  "SwitchStatement",
]);

export const check: {
  (failures: ReadonlyArray<string>): (name: string) => Check;
  (name: string, failures: ReadonlyArray<string>): Check;
} = Function.dual(2, (name: string, failures: ReadonlyArray<string>): Check => ({
  name,
  failures,
}));

export const inspect: {
  (
    files: ReadonlyArray<string>,
    find: (source: SourceFile) => ReadonlyArray<string>,
  ): (tree: Tree) => ReadonlyArray<string>;
  (
    tree: Tree,
    files: ReadonlyArray<string>,
    find: (source: SourceFile) => ReadonlyArray<string>,
  ): ReadonlyArray<string>;
} = Function.dual(
  3,
  (
    tree: Tree,
    files: ReadonlyArray<string>,
    find: (source: SourceFile) => ReadonlyArray<string>,
  ): ReadonlyArray<string> =>
    Array.flatMap(files, (file) =>
      Result.match(parseSource(tree, file), {
        onFailure: (problem) => [problem],
        onSuccess: find,
      }),
    ),
);

export const required: {
  (file: string): (tree: Tree) => ReadonlyArray<string>;
  (tree: Tree, file: string): ReadonlyArray<string>;
} = Function.dual(2, (tree: Tree, file: string): ReadonlyArray<string> =>
  tree.files.includes(file) ? [] : [`${file} is missing`],
);

export const flagged: {
  (
    matches: (node: AstNode) => boolean,
    problem: string,
  ): (source: SourceFile) => ReadonlyArray<string>;
  (source: SourceFile, matches: (node: AstNode) => boolean, problem: string): ReadonlyArray<string>;
} = Function.dual(
  3,
  (
    source: SourceFile,
    matches: (node: AstNode) => boolean,
    problem: string,
  ): ReadonlyArray<string> =>
    Array.map(
      Array.filter(nodesOf(source.program), matches),
      (node) => `${place(source, node)} ${problem}`,
    ),
);

export const judgeLaws: {
  (
    dir: string,
    judge: (laws: ReadonlyArray<Law>) => ReadonlyArray<string>,
  ): (tree: Tree) => ReadonlyArray<string>;
  (
    tree: Tree,
    dir: string,
    judge: (laws: ReadonlyArray<Law>) => ReadonlyArray<string>,
  ): ReadonlyArray<string>;
} = Function.dual(
  3,
  (
    tree: Tree,
    dir: string,
    judge: (laws: ReadonlyArray<Law>) => ReadonlyArray<string>,
  ): ReadonlyArray<string> =>
    Result.match(lawsUnder(tree, dir), {
      onFailure: (problem) => [problem],
      onSuccess: judge,
    }),
);
