import { Array } from "effect";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { InstrumentedSites } from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";
import { installedModules } from "starship-engine:installed-modules";
import type { InstalledModule } from "starship-engine:installed-modules";
import { createLeanSites } from "./lean-sites.ts";
import type { Bundle } from "./messages.ts";
import type { LeanSites } from "./sites.ts";
import { SITES } from "./sites.ts";
import { StaleEngine } from "./stale-engine.ts";

type ImportMeta = {
  readonly url: string;
  readonly path: string;
  readonly filename: string;
  readonly dir: string;
  readonly dirname: string;
  readonly env: NodeJS.ProcessEnv;
  readonly main: false;
};

type Evaluate = (installed: ReadonlyArray<InstalledModule>, meta: ImportMeta) => Promise<void>;

type FileFactory = (sites: InstrumentedSites) => Evaluate;

export type LoadedFile = {
  readonly lean: LeanSites;
  readonly load: (sites: InstrumentedSites) => Promise<void>;
};

const installedModule = (key: string): Promise<InstalledModule> => {
  const load = installedModules.get(key);
  return load === undefined
    ? Promise.reject(StaleEngine.make({ message: `${key} is not compiled into this engine` }))
    : load();
};

const metaOf = (file: string): ImportMeta => ({
  url: pathToFileURL(file).href,
  path: file,
  filename: file,
  dir: dirname(file),
  dirname: dirname(file),
  env: process.env,
  main: false,
});

const isLeanFactory = <Value>(value: Value): value is Value & typeof createLeanSites =>
  typeof value === "function";

const isFileFactory = <Value>(value: Value): value is Value & FileFactory =>
  typeof value === "function";

export const loadFile = async ({ file, code, installed }: Bundle): Promise<LoadedFile> => {
  const modules = await Promise.all(Array.map(installed, installedModule));
  const makeSites = new Function(`return (${createLeanSites})()`);
  const makeFile = new Function(SITES, `return ${code}`);
  if (!isLeanFactory(makeSites) || !isFileFactory(makeFile)) {
    throw new Error(`${file} gave no function`);
  }
  return {
    lean: makeSites(),
    load: (sites) => makeFile(sites)(modules, metaOf(file)),
  };
};
