import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fixturePackage, scratchDirs } from "./runner.testkit.ts";
import { byOracleLoads } from "./source-order.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("byOracleLoads", () => {
  test("puts the files most oracle files load first and the files none loads last", () => {
    const pkg = fixturePackage(join(scratch.make(), "p"), "@fixture/p", {
      "src/a-unused.ts": "export const a = 1;\n",
      "src/b-typed.ts": "export type B = string;\n",
      "src/c-one.ts": 'import { z } from "./z-both.ts";\nexport const c = z;\n',
      "src/d-lazy.ts": 'export { z } from "./z-both.ts";\n',
      "src/z-both.ts": "export const z = 1;\n",
      "src/one.oracle.test.ts":
        'import type { B } from "./b-typed.ts";\nimport { c } from "./c-one.ts";\nconst b: B = `${c}`;\nconsole.log(b);\n',
      "src/two.oracle.test.ts": 'console.log(await import("./d-lazy.ts"));\n',
    });
    expect(
      byOracleLoads(
        pkg,
        ["src/a-unused.ts", "src/b-typed.ts", "src/c-one.ts", "src/d-lazy.ts", "src/z-both.ts"],
        ["src/one.oracle.test.ts", "src/two.oracle.test.ts"],
      ),
    ).toEqual([
      "src/z-both.ts",
      "src/c-one.ts",
      "src/d-lazy.ts",
      "src/a-unused.ts",
      "src/b-typed.ts",
    ]);
  });
});
