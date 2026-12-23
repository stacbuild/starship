import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { HandOver } from "./hand-over.ts";

const GENERATED_CONFIG = "node_modules/.starship-oracle/vitest.config.mjs";
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const OWN_CONFIG = /^vite(?:st)?\.config\./;
const UNREAD_DIRECTORIES: ReadonlySet<string> = new Set(["node_modules", ".git"]);
const INCLUDE = /"include": (?<list>\[[^\]]*\])/;
const NO_SETUP = /"setupFiles": \[\]/;
const GLOB = /(?<!\\)[*?{[]/;

const testFilesUnder = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (UNREAD_DIRECTORIES.has(entry.name)) {
      return [];
    }
    const path = join(directory, entry.name);
    const kind = entry.isSymbolicLink() ? statSync(path, { throwIfNoEntry: false }) : entry;
    if (kind?.isDirectory() === true) {
      return testFilesUnder(path);
    }
    return kind?.isFile() === true && TEST_FILE.test(entry.name) ? [path] : [];
  });

const listedIn = (text: string): ReadonlyArray<string> => {
  const list = INCLUDE.exec(text)?.groups?.["list"];
  const files: unknown = list === undefined || !NO_SETUP.test(text) ? [] : JSON.parse(list);
  return Array.isArray(files) ? files.map(String) : [];
};

export const testFilesOf = (pkg: string, config: string | undefined): ReadonlyArray<string> => {
  if (config === undefined) {
    const own = readdirSync(pkg).find((name) => OWN_CONFIG.test(name));
    if (own !== undefined) {
      throw new HandOver(`the package has its own ${own}`);
    }
    return testFilesUnder(pkg).toSorted();
  }
  if (config !== GENERATED_CONFIG) {
    throw new HandOver(`--config ${config} is not the one that starship generates`);
  }
  const names = listedIn(readFileSync(join(pkg, config), "utf8"));
  if (names.length === 0 || names.some((name) => GLOB.test(name))) {
    throw new HandOver(`${config} does not list its test files`);
  }
  return names.map((name) => join(pkg, name.replaceAll(/\\(.)/g, "$1"))).toSorted();
};
