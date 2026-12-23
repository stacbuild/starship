import fs, { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import nodeModule from "node:module";
import { basename, delimiter, dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainThread } from "node:worker_threads";

const NOT_FOUND = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);

const TOOLCHAIN = /^(?:vitest|vite|esbuild|fast-check|@tanstack\/oracles)(?:\/.*)?$/;

const HARNESS =
  /[\\/](?:\.oracle-gaps-[^\\/]+|oracle-gaps-[^\\/]+[\\/]bundles|node_modules[\\/]\.starship-oracle)[\\/]/;

const BUNDLE = /[\\/]oracle-gaps-[^\\/]+[\\/]bundles[\\/](.+)-[0-9a-f]{16}\.mjs$/;

const GAP_SESSION = /[\\/]oracle-gaps[\\/](?:index|daemon)\.mjs$/;

const KERNEL_VERSION = "/proc/version";

const PATCHED = join(import.meta.dirname, "engine", "oracle-gaps");

const INSTALLED_GAPS = /[\\/]@tanstack[\\/]oracles[\\/]oracle-gaps[\\/]([^\\/]+)$/;

function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const HOME = canonical(dirname(import.meta.dirname));

const parents = (process.env.STARSHIP_ORACLE_NODE_MODULES ?? "")
  .split(delimiter)
  .filter((dir) => dir.length > 0 && basename(dir) === "node_modules")
  .map((dir) => pathToFileURL(join(dirname(dir), "starship-oracle-resolve.mjs")).href);

function parseBundleOrigins() {
  const raw = process.env.STARSHIP_ORACLE_BUNDLE_ORIGINS;
  if (typeof raw !== "string" || raw.length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

const bundleOrigins = parseBundleOrigins();

function isBare(specifier) {
  return !/^(?:\.{0,2}\/|#|[A-Za-z][A-Za-z0-9+.-]*:)/.test(specifier);
}

function pathOf(url) {
  if (typeof url !== "string" || !url.startsWith("file:")) {
    return undefined;
  }
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

function trusted(specifier, parentURL) {
  if (TOOLCHAIN.test(specifier)) {
    return true;
  }
  const parent = pathOf(parentURL);
  return parent !== undefined && (parent.startsWith(`${HOME}${sep}`) || HARNESS.test(parent));
}

function missing(error) {
  return (
    typeof error === "object" && error !== null && "code" in error && NOT_FOUND.has(error.code)
  );
}

function candidatesFor(parentURL) {
  const parent = pathOf(parentURL);
  const match = parent === undefined ? null : BUNDLE.exec(parent);
  const origin = match === null ? undefined : bundleOrigins[match[1]];
  return typeof origin === "string" ? [pathToFileURL(origin).href, ...parents] : parents;
}

function resolveFromParents(specifier, context, nextResolve, original) {
  for (const parentURL of candidatesFor(context.parentURL)) {
    try {
      return nextResolve(specifier, { ...context, parentURL });
    } catch (error) {
      if (!missing(error)) {
        throw error;
      }
    }
  }
  throw original;
}

function keepKernelVersionUnrecorded() {
  const unrecorded = fs.readFileSync;
  Object.defineProperty(fs, "readFileSync", {
    configurable: true,
    enumerable: true,
    get: () => unrecorded,
    set(recorded) {
      const value = function (path, ...rest) {
        const read = path === KERNEL_VERSION ? unrecorded : recorded;
        return read.call(this, path, ...rest);
      };
      Object.defineProperties(value, Object.getOwnPropertyDescriptors(recorded));
      Object.defineProperty(fs, "readFileSync", {
        configurable: true,
        enumerable: true,
        value,
        writable: true,
      });
    },
  });
}

if (isMainThread && GAP_SESSION.test(process.argv[1] ?? "")) {
  keepKernelVersionUnrecorded();
}

const patched = new Set(existsSync(PATCHED) ? readdirSync(PATCHED) : []);

if (typeof nodeModule.registerHooks === "function" && patched.size > 0) {
  nodeModule.registerHooks({
    load(url, context, nextLoad) {
      const name = INSTALLED_GAPS.exec(pathOf(url) ?? "")?.[1];
      return name === undefined || !patched.has(name)
        ? nextLoad(url, context)
        : {
            format: "module",
            shortCircuit: true,
            source: readFileSync(join(PATCHED, name), "utf8"),
          };
    },
  });
}

if (
  typeof nodeModule.registerHooks === "function" &&
  (parents.length > 0 || Object.keys(bundleOrigins).length > 0)
) {
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (!missing(error) || !isBare(specifier) || !trusted(specifier, context.parentURL)) {
          throw error;
        }
        return resolveFromParents(specifier, context, nextResolve, error);
      }
    },
  });
}
