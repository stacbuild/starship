import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { lines, scratchDirs, writeFiles } from "../runner.testkit.ts";
import type { JudgedMistake } from "./type-rejections.ts";
import { withTypeErrors } from "./type-rejections.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const MANY = 40;

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noEmit: true,
    noUnusedLocals: true,
    module: "esnext",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    types: [],
  },
  include: ["src"],
});

const LIMITS = lines(
  'const last = "largo 🏛";',
  'export const kinds = ["short", last] as const;',
  "export const digits = 4;",
  "export const sizes = { unit: 1, shown: 2 };",
);

const READER = lines(
  'import { digits, sizes } from "./limits.ts";',
  "export const shown = digits.toFixed(sizes.shown);",
  'export const wrong: number = "an error of its own";',
);

const survivor = (original: string, replacement: string, code = LIMITS): JudgedMistake => ({
  id: `${original} -> ${replacement}`,
  outcome: "survived",
  source: "src/limits.ts",
  schema: true,
  position: code.indexOf(original),
  original,
  replacement,
});

const packageIn = (root: string, files: Readonly<Record<string, string>>): string => {
  const directory = join(root, "packages/limits");
  writeFiles(directory, { "src/limits.ts": LIMITS, "src/reader.ts": READER, ...files });
  return directory;
};

const outcomesOf = async (
  root: string,
  directory: string,
  mistakes: ReadonlyArray<JudgedMistake>,
): Promise<ReadonlyArray<string>> =>
  (await withTypeErrors({ root, directory, tsconfig: undefined }, mistakes)).map(
    ({ outcome }) => outcome,
  );

describe("an unnoticed schema mistake", () => {
  test("is a type error only when TypeScript rejects it, not for a name it leaves unused or an error that was there", async () => {
    const root = scratch.make();
    const directory = packageIn(root, { "tsconfig.json": TSCONFIG });
    expect(
      await outcomesOf(root, directory, [
        survivor("4", '"4"'),
        survivor("4", "5"),
        survivor('["short", last]', '["short"]'),
        survivor("unit: 1", ""),
        survivor("shown: 2", ""),
      ]),
    ).toEqual(["type-error", "survived", "survived", "survived", "type-error"]);
  });

  test("keeps its outcome when an oracle noticed it, no oracle owns it, or it is no schema mistake", async () => {
    const root = scratch.make();
    const directory = packageIn(root, { "tsconfig.json": TSCONFIG });
    const rejected = survivor("4", '"4"');
    expect(
      await outcomesOf(root, directory, [
        { ...rejected, outcome: "killed" },
        { ...rejected, outcome: "uncovered" },
        { ...rejected, outcome: "uncovered", detectedOutcome: "not-distinguished" },
        { ...rejected, schema: undefined },
      ]),
    ).toEqual(["killed", "uncovered", "type-error", "survived"]);
  });

  test("keeps its outcome in a package without a tsconfig.json", async () => {
    const root = scratch.make();
    const directory = packageIn(root, {});
    expect(await outcomesOf(root, directory, [survivor("4", '"4"')])).toEqual(["survived"]);
  });

  test("is judged alone, however many there are", async () => {
    const root = scratch.make();
    const names = Array.from({ length: MANY }, (_, index) => `limit${index}`);
    const code = lines(...names.map((name, index) => `export const ${name} = ${index + 1}000;`));
    const uses = names.map((name, index) => (index % 2 === 0 ? `${name}.toFixed(0)` : name));
    const directory = packageIn(root, {
      "tsconfig.json": TSCONFIG,
      "src/limits.ts": code,
      "src/reader.ts": lines(
        `import { ${names.join(", ")} } from "./limits.ts";`,
        `export const shown = [${uses.join(", ")}];`,
      ),
    });
    const mistakes = names.map((_, index) => survivor(` ${index + 1}000`, ` "${index}"`, code));
    expect(await outcomesOf(root, directory, mistakes)).toEqual(
      names.map((_, index) => (index % 2 === 0 ? "type-error" : "survived")),
    );
  });
});
