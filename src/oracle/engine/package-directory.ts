import { isAbsolute, join, resolve } from "node:path";
import type { Wrap } from "./wrap.ts";
import { wrapMember } from "./wrap.ts";

export const PATH_MODULES: ReadonlyArray<string> = ["path", "path/posix", "url"];

const FILE_CALL = /^[a-z]/;
const NAMES_TWO_FILES = /^(?:copyFile|cp|link|rename)(?:Sync)?$/;
const NAMES_A_LINK = /^symlink(?:Sync)?$/;

let directory = process.cwd();

export const enterPackage = (entered: string): void => {
  directory = entered;
};

const resolvePlaces =
  (places: ReadonlyArray<number>): Wrap =>
  (run) =>
    function (...args) {
      for (const place of places) {
        const path = args[place];
        if (typeof path === "string" && !isAbsolute(path)) {
          args.splice(place, 1, join(directory, path));
        }
      }
      return run.apply(this, args);
    };

const placesOf = (call: string): ReadonlyArray<number> => {
  if (NAMES_A_LINK.test(call)) {
    return [1];
  }
  return NAMES_TWO_FILES.test(call) ? [0, 1] : [0];
};

const startAtPackage: Wrap = (run) =>
  function (...args) {
    const from: Array<unknown> = args;
    from.unshift(directory);
    return run.apply(this, args);
  };

const betweenResolved: Wrap = (run) =>
  function (...args) {
    for (const [place, path] of args.entries()) {
      if (typeof path === "string") {
        args.splice(place, 1, resolve(directory, path));
      }
    }
    return run.apply(this, args);
  };

export const installPackageDirectory = (): void => {
  process.cwd = () => directory;
  for (const name of ["fs", "fs/promises"]) {
    const module = process.getBuiltinModule(`node:${name}`) ?? {};
    for (const call of Object.keys(module).filter((key) => FILE_CALL.test(key))) {
      wrapMember(module, call, resolvePlaces(placesOf(call)));
    }
  }
  const path = process.getBuiltinModule("node:path");
  wrapMember(path, "resolve", startAtPackage);
  wrapMember(path, "relative", betweenResolved);
  wrapMember(process.getBuiltinModule("node:url"), "pathToFileURL", resolvePlaces([0]));
};
