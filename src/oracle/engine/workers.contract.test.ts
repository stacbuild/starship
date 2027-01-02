import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import { compilesInBackground, workersFor } from "./workers.ts";

const asked = (...contexts: ReadonlyArray<number>) =>
  Array.map(contexts, (count) => ({ args: ["--package", ".", "--contexts", String(count)] }));

const NOT_ASKED = [{ args: ["--package", "."] }];

describe("engine workers", () => {
  test.each([
    { cpus: 1, workers: 2 },
    { cpus: 4, workers: 4 },
    { cpus: 18, workers: 16 },
  ])(
    "starts $workers workers on $cpus CPUs when no check asks for a count",
    ({ cpus, workers }) => {
      expect(workersFor(NOT_ASKED, cpus)).toBe(workers);
    },
  );

  test("takes the highest --contexts of the checks", () => {
    expect(workersFor([...asked(3, 5), ...NOT_ASKED], 18)).toBe(5);
  });

  test.each([
    { does: "on when every worker has three CPUs", checks: asked(6), cpus: 18, isOn: true },
    { does: "off when a worker has fewer", checks: asked(7), cpus: 18, isOn: false },
    { does: "off when workers fill the machine", checks: asked(4), cpus: 4, isOn: false },
    { does: "off for the default count", checks: NOT_ASKED, cpus: 18, isOn: false },
  ])("turns background JIT compilation $does", ({ checks, cpus, isOn }) => {
    expect(compilesInBackground(checks, cpus)).toBe(isOn);
  });
});
