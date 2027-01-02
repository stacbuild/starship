import { Array, Option, String } from "effect";

const ADAPTER_DIRS: ReadonlyArray<readonly ["repo" | "http", string]> = [
  ["repo", "src/repo/"],
  ["http", "src/http/"],
];

export function adapterOf(fileRelative: string): "repo" | "http" | undefined {
  const path = String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(fileRelative));
  return Option.getOrUndefined(
    Array.findFirst(ADAPTER_DIRS, ([, dir]) => String.startsWith(dir)(path)),
  )?.[0];
}

const WIRING_FILE = /^src\/(?:index|live)\.[cm]?tsx?$/;

export const isWiringFile = (fileRelative: string): boolean => WIRING_FILE.test(fileRelative);
