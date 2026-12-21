import { describe, expect, test } from "bun:test";
import {
  missingOraclePeers,
  ORACLE_PEERS,
  oraclePeerInstallCommand,
  oraclePeerInstalled,
  oraclePeersProblem,
} from "./peers.ts";

describe("oracle peers", () => {
  test("finds an installed peer, misses an absent package, and lists missing peers in install order", () => {
    expect(ORACLE_PEERS.every(oraclePeerInstalled)).toBe(true);
    expect(oraclePeerInstalled("@stacbuild/no-such-peer")).toBe(false);
    expect(missingOraclePeers((name) => name === "vitest")).toEqual([
      "@tanstack/oracles",
      "fast-check",
      "esbuild",
    ]);
    expect(missingOraclePeers()).toEqual([]);
  });

  test("names what is missing and one install command with a tested version of every peer", () => {
    const [summary, command] = oraclePeersProblem(["vitest", "esbuild"]).split("\n");
    expect(summary).toStartWith("starship oracle: vitest, esbuild are not installed.");
    expect(command).toMatch(
      /^ {2}bun add --dev --exact @tanstack\/oracles@\d+\.\d+\.\d+ vitest@\d+\.\d+\.\d+ fast-check@\d+\.\d+\.\d+ esbuild@\d+\.\d+\.\d+$/,
    );
    expect(oraclePeersProblem(["vitest"])).toStartWith("starship oracle: vitest is not installed.");
  });

  test("gives the same install command the refusal prints, and none when nothing is missing", () => {
    const [, line] = oraclePeersProblem(["fast-check"]).split("\n");
    expect(oraclePeerInstallCommand(["fast-check"])).toBe(line?.trim());
    expect(oraclePeerInstallCommand(["esbuild", "vitest"])).toBe(line?.trim());
    expect(oraclePeerInstallCommand([])).toBeUndefined();
  });
});
