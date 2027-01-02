import { Array, Function, String } from "effect";
import { resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import type { PackageGraph } from "./callee-graph.ts";
import { packageGraph } from "./callee-graph.ts";
import { lawOwnsInProgram, parseProgram } from "./law-calls.ts";
import type { LoadProgram } from "./module-links.ts";
import { programLoader, readText } from "./module-links.ts";
import { exportedFiles } from "./package-exports.ts";
import { discoverOracleFiles } from "./package-files.ts";
import { normalizeLawText } from "./static-text.ts";

export type OwnedLaw = {
  readonly id: string;
  readonly path: string;
  readonly owns: ReadonlyArray<string>;
  readonly statementLength: number | undefined;
  readonly feature: string | undefined;
};

export type LocalLaw = OwnedLaw & {
  readonly node: AstNode;
  readonly driver: AstNode | undefined;
};

const lawsCache = new Map<string, ReadonlyArray<OwnedLaw>>();

const graphCache = new Map<string, PackageGraph>();

const loaderCache = new Map<string, LoadProgram>();

const exportsCache = new Map<string, ReadonlySet<string>>();

const lineCache = new Map<string, number | undefined>();

export function clearPackageLawCaches(): void {
  lawsCache.clear();
  graphCache.clear();
  loaderCache.clear();
  exportsCache.clear();
  lineCache.clear();
}

export const lawsInProgram: {
  (program: AstNode): (path: string) => ReadonlyArray<LocalLaw>;
  (path: string, program: AstNode): ReadonlyArray<LocalLaw>;
} = Function.dual(2, (path: string, program: AstNode): ReadonlyArray<LocalLaw> =>
  Array.map(lawOwnsInProgram(program), ({ statement, ...law }) => ({
    ...law,
    path,
    statementLength: statement === undefined ? undefined : normalizeLawText(statement).length,
  })),
);

function lawsOfFile(path: string): ReadonlyArray<OwnedLaw> {
  const cached = lawsCache.get(path);
  if (cached !== undefined) {
    return cached;
  }
  const text = readText(path);
  const program = text === undefined ? undefined : parseProgram(path, text);
  const laws =
    program === undefined
      ? []
      : Array.map(lawsInProgram(path, program), ({ id, owns, statementLength, feature }) => ({
          id,
          path,
          owns,
          statementLength,
          feature,
        }));
  lawsCache.set(path, laws);
  return laws;
}

export const siblingLaws: {
  (current: string): (packageDir: string) => ReadonlyArray<OwnedLaw>;
  (packageDir: string, current: string): ReadonlyArray<OwnedLaw>;
} = Function.dual(2, (packageDir: string, current: string): ReadonlyArray<OwnedLaw> =>
  Array.flatMap(
    Array.filter(
      Array.map(discoverOracleFiles(packageDir), (file) => resolve(packageDir, file)),
      (path) => path !== current,
    ),
    lawsOfFile,
  ),
);

export function loaderOfPackage(packageDir: string): LoadProgram {
  const load = loaderCache.get(packageDir) ?? programLoader();
  loaderCache.set(packageDir, load);
  return load;
}

export function exportsOfPackage(packageDir: string): ReadonlySet<string> {
  const files =
    exportsCache.get(packageDir) ?? exportedFiles(packageDir, loaderOfPackage(packageDir));
  exportsCache.set(packageDir, files);
  return files;
}

export function graphOfPackage(packageDir: string): PackageGraph {
  const cached = graphCache.get(packageDir);
  if (cached !== undefined) {
    return cached;
  }
  const graph = packageGraph(packageDir, loaderOfPackage(packageDir));
  graphCache.set(packageDir, graph);
  return graph;
}

export function nonBlankLines(path: string): number | undefined {
  if (!lineCache.has(path)) {
    const text = readText(path);
    lineCache.set(
      path,
      text === undefined
        ? undefined
        : Array.filter(String.split(text, "\n"), (line) => String.trim(line).length > 0).length,
    );
  }
  return lineCache.get(path);
}
