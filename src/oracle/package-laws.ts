import { resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import type { PackageGraph } from "./callee-graph.ts";
import { packageGraph } from "./callee-graph.ts";
import { lawOwnsInProgram, parseProgram } from "./law-calls.ts";
import { programLoader, readText } from "./module-links.ts";
import { discoverOracleFiles } from "./package-files.ts";
import { normalizeLawText } from "./static-text.ts";

export type OwnedLaw = {
  readonly id: string;
  readonly path: string;
  readonly owns: ReadonlyArray<string>;
  readonly statementLength: number | undefined;
};

export type LocalLaw = OwnedLaw & {
  readonly node: AstNode;
  readonly driver: AstNode | undefined;
};

const lawsCache = new Map<string, ReadonlyArray<OwnedLaw>>();

const graphCache = new Map<string, PackageGraph>();

const lineCache = new Map<string, number | undefined>();

export function clearPackageLawCaches(): void {
  lawsCache.clear();
  graphCache.clear();
  lineCache.clear();
}

export function lawsInProgram(path: string, program: AstNode): ReadonlyArray<LocalLaw> {
  return lawOwnsInProgram(program).map(({ statement, ...law }) => ({
    ...law,
    path,
    statementLength: statement === undefined ? undefined : normalizeLawText(statement).length,
  }));
}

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
      : lawsInProgram(path, program).map(({ id, owns, statementLength }) => ({
          id,
          path,
          owns,
          statementLength,
        }));
  lawsCache.set(path, laws);
  return laws;
}

export function siblingLaws(packageDir: string, current: string): ReadonlyArray<OwnedLaw> {
  return discoverOracleFiles(packageDir)
    .map((file) => resolve(packageDir, file))
    .filter((path) => path !== current)
    .flatMap(lawsOfFile);
}

export function graphOfPackage(packageDir: string): PackageGraph {
  const cached = graphCache.get(packageDir);
  if (cached !== undefined) {
    return cached;
  }
  const graph = packageGraph(packageDir, programLoader());
  graphCache.set(packageDir, graph);
  return graph;
}

export function nonBlankLines(path: string): number | undefined {
  if (!lineCache.has(path)) {
    lineCache.set(
      path,
      readText(path)
        ?.split("\n")
        .filter((line) => line.trim().length > 0).length,
    );
  }
  return lineCache.get(path);
}
