import { Array, Result, Schema, String } from "effect";
import { builtinModules } from "node:module";
import { GUARDED_MODULES } from "./guards.ts";

export const GUARDED = "guarded-builtin";

const BUN_MODULES: ReadonlySet<string> = new Set(["bun", "undici", "ws"]);

const builtins = (): ReadonlyArray<readonly [key: string, source: string]> =>
  Array.flatMap(builtinModules, (name) => {
    const source = GUARDED_MODULES.includes(name) ? `${GUARDED}:${name}` : name;
    return String.includes(":")(name) || BUN_MODULES.has(name)
      ? [[name, source]]
      : [
          [name, source],
          [`node:${name}`, source],
        ];
  });

export const installedModulesSource = (modules: ReadonlyMap<string, string>): string => {
  const entries = Array.map(
    [...builtins(), ...modules],
    ([key, source]) =>
      `[${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(key))}, () => import(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(source))})]`,
  );
  return `export const installedModules = new Map([\n${Array.join(entries, ",\n")}\n]);`;
};
