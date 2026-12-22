import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const TYPESCRIPT = new Bun.Transpiler({ loader: "ts" });

const TSX = new Bun.Transpiler({ loader: "tsx" });

function resolved(specifier: string, from: string): ReadonlyArray<string> {
  try {
    return [realpathSync(Bun.resolveSync(specifier, dirname(from)))];
  } catch {
    return [];
  }
}

function importsOf(path: string): ReadonlyArray<string> {
  try {
    const transpiler = path.endsWith("x") ? TSX : TYPESCRIPT;
    return transpiler
      .scanImports(readFileSync(path, "utf8"))
      .flatMap((link) => resolved(link.path, path));
  } catch {
    return [];
  }
}

export function byOracleLoads(
  packageDir: string,
  sources: ReadonlyArray<string>,
  oracleFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const root = realpathSync(packageDir);
  const pathOf = (file: string): string => join(root, file);
  const inPackage = new Set([...sources, ...oracleFiles].map(pathOf));
  const links = new Map<string, ReadonlyArray<string>>();
  const linksOf = (path: string): ReadonlyArray<string> => {
    const known = links.get(path) ?? importsOf(path).filter((target) => inPackage.has(target));
    links.set(path, known);
    return known;
  };
  const loads = new Map<string, number>();
  for (const oracleFile of oracleFiles) {
    const seen = new Set([pathOf(oracleFile)]);
    for (const path of seen) {
      for (const target of linksOf(path)) {
        seen.add(target);
      }
      loads.set(path, (loads.get(path) ?? 0) + 1);
    }
  }
  const loadsOf = (source: string): number => loads.get(pathOf(source)) ?? 0;
  return sources.toSorted((a, b) => loadsOf(b) - loadsOf(a) || a.localeCompare(b));
}
