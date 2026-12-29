import { Array, Function } from "effect";
import { posix } from "node:path";
import { isE2eFile, isProductionFile, isTestkitFile } from "../core/index.ts";
import { discoverWorkspaces } from "../dag/index.ts";
import { repoResolver, scanModule } from "../deadcode/index.ts";
import type { SourceFile } from "./e2e-usage.ts";

const CONFIG_FILE = /\.config\.[cm]?[jt]sx?$/;

const isEntry = ({ file }: SourceFile): boolean => isE2eFile(file) || isTestkitFile(file);

const isHelper = ({ file }: SourceFile): boolean =>
  isProductionFile(file) && !CONFIG_FILE.test(posix.basename(file));

function specifiersOf({ file, source }: SourceFile): ReadonlyArray<string> {
  const { references, exports, stars } = scanModule(file, source);
  return [
    ...Array.map(references, ({ specifier }) => specifier),
    ...Array.flatMap(exports, ({ from }) => (from === undefined ? [] : [from.specifier])),
    ...stars,
  ];
}

export const e2eSources: {
  (
    files: ReadonlyArray<string>,
    owned: ReadonlyArray<SourceFile>,
  ): (root: string) => ReadonlyArray<SourceFile>;
  (
    root: string,
    files: ReadonlyArray<string>,
    owned: ReadonlyArray<SourceFile>,
  ): ReadonlyArray<SourceFile>;
} = Function.dual(
  3,
  (
    root: string,
    files: ReadonlyArray<string>,
    owned: ReadonlyArray<SourceFile>,
  ): ReadonlyArray<SourceFile> => {
    const resolver = repoResolver(root, files, discoverWorkspaces(root).workspaces);
    const waiting = new Map(
      Array.flatMap(owned, (source) => (isHelper(source) ? [[source.file, source] as const] : [])),
    );
    const reached: Array<SourceFile> = Array.filter(owned, isEntry);
    for (const module of reached) {
      for (const specifier of specifiersOf(module)) {
        const targets = resolver.specifier(module.file, specifier);
        for (const target of targets === "external" ? [] : targets) {
          const helper = waiting.get(target);
          if (helper !== undefined) {
            waiting.delete(target);
            reached.push(helper);
          }
        }
      }
    }
    return reached;
  },
);
