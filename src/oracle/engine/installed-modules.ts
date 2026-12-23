import { builtinModules } from "node:module";
import { GUARDED_MODULES } from "./guards.ts";

export const GUARDED = "guarded-builtin";

const BUN_MODULES: ReadonlySet<string> = new Set(["bun", "undici", "ws"]);

const builtins = (): ReadonlyArray<readonly [key: string, source: string]> =>
  builtinModules.flatMap((name) => {
    const source = GUARDED_MODULES.includes(name) ? `${GUARDED}:${name}` : name;
    return name.includes(":") || BUN_MODULES.has(name)
      ? [[name, source]]
      : [
          [name, source],
          [`node:${name}`, source],
        ];
  });

export const installedModulesSource = (modules: ReadonlyMap<string, string>): string => {
  const entries = [...builtins(), ...modules].map(
    ([key, source]) => `[${JSON.stringify(key)}, () => import(${JSON.stringify(source)})]`,
  );
  return `export const installedModules = new Map([\n${entries.join(",\n")}\n]);`;
};
