import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EngineBuild } from "./build.ts";
import { enginePath } from "./build.ts";

export const ENGINES = "node_modules/.starship-oracle/engine";

type Told = { readonly build: EngineBuild; readonly told: ReadonlyArray<string> };

export const buildIn = (root: string, received?: NodeJS.Signals): Told => {
  const told: Array<string> = [];
  return {
    told,
    build: {
      root,
      signals: { received: () => received, track: () => () => undefined },
      tell: (line) => {
        told.push(line);
      },
    },
  };
};

export const writeOldEngine = (path: string, age: number): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "an engine");
  const then = new Date(Date.now() - age);
  utimesSync(path, then, then);
  utimesSync(dirname(path), then, then);
  return path;
};

export const writeEngine = (root: string): string => writeOldEngine(enginePath(root), 0);

export const enginesOf = (root: string): string => join(root, ENGINES);
