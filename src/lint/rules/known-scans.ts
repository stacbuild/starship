import { readFileSync, statSync } from "node:fs";
import { parseSync } from "oxc-parser";
import { isAstNode } from "./branches.ts";
import type { IoScan } from "./io-modules.ts";
import { scanIo } from "./io-modules.ts";

type KnownScan = { readonly stamp: string; readonly scan: IoScan | undefined };

const SCRIPT = /(?<!\.d)\.[cm]?[jt]sx?$/;

const knownScans = new Map<string, KnownScan>();

function parseScan(path: string): IoScan | undefined {
  const parsed = parseSync(path, readFileSync(path, "utf8"), { preserveParens: false });
  const program: unknown = parsed.program;
  return isAstNode(program) ? scanIo(program) : undefined;
}

export function scanOf(path: string): IoScan | undefined {
  const stats = SCRIPT.test(path) ? statSync(path, { throwIfNoEntry: false }) : undefined;
  if (stats?.isFile() !== true) {
    return undefined;
  }
  const stamp = `${stats.mtimeMs}:${stats.size}`;
  const known = knownScans.get(path);
  if (known?.stamp === stamp) {
    return known.scan;
  }
  const scan = parseScan(path);
  knownScans.set(path, { stamp, scan });
  return scan;
}
