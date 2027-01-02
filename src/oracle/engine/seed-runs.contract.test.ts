import { expect, test } from "bun:test";
import { passOf } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { hasFailed } from "./seed-runs.ts";

const FILE = "/pkg/src/a.oracle.test.ts";

test("a run that the engine stopped at its time limit is a failed run of its seed", () => {
  const stopped = passOf([[{ file: FILE, timedOut: true, seconds: 600, cause: "out of time" }]]);

  expect(hasFailed({ pass: stopped })).toBe(true);
  expect([...stopped.failed.values()]).toEqual(["its run timed out"]);
});
