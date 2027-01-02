import { afterEach, describe, expect, test } from "bun:test";
import { String } from "effect";
import { join, posix } from "node:path";
import { lines, scratchDirs, writeFiles } from "../runner.testkit.ts";
import { bundleFile } from "./bundling.ts";
import type { Bundle } from "./messages.ts";

const scratch = scratchDirs();
const ENTRY = "guide.ts";
const GUIDE = lines(
  "",
  'import { createHmac, timingSafeEqual } from "node:crypto";',
  'import "node:os";',
  "export { foo };",
  'export * from "node:url";',
  "const here = import.meta.url;",
);
const COMMENT = "/*! → 😀 é: these characters take more UTF-8 bytes than UTF-16 units */";

afterEach(() => {
  scratch.dispose();
});

const bundled = (files: Readonly<Record<string, string>>): Promise<Bundle> => {
  const root = scratch.make();
  writeFiles(root, files);
  return bundleFile({ file: join(root, ENTRY), replaced: new Map() });
};

type Tell = (value: unknown) => void;
type Run = (modules: ReadonlyArray<unknown>, meta: { readonly url: string }) => Promise<void>;

const isRunOf = <Value>(value: Value): value is Value & ((tell: Tell) => Run) =>
  typeof value === "function";

const evaluated = async ({ code, installed }: Bundle): Promise<ReadonlyArray<unknown>> => {
  const told: Array<unknown> = [];
  const runOf = new Function("tell", `return ${code}`);
  if (!isRunOf(runOf)) {
    throw new Error("the bundle gave no function");
  }
  const modules: Array<unknown> = [];
  for (const key of installed) {
    modules.push(await import(key));
  }
  await runOf((value) => {
    told.push(value);
  })(modules, { url: "file:///guide.ts" });
  return told;
};

const TELL = "declare const tell: (value: unknown) => void;";

describe("the function of a bundle", () => {
  test("keeps module syntax inside template literals, strings, and comments, after characters outside ASCII", async () => {
    const bundle = await bundled({
      [ENTRY]: lines(
        COMMENT,
        'import { sep } from "node:path";',
        TELL,
        `const guide = (): string => \`${GUIDE}\${sep}\${import.meta.url}\`;`,
        'tell(guide()); tell("import.meta"); tell(import.meta.url);',
        "/*! import.meta stays in a comment */",
        "export { guide };",
      ),
    });

    expect(bundle.installed).toEqual(["path"]);
    expect(bundle.code).toContain(COMMENT);
    expect(bundle.code).toContain("/*! import.meta stays in a comment */");
    expect(await evaluated(bundle)).toEqual([
      `${GUIDE}${posix.sep}file:///guide.ts`,
      "import.meta",
      "file:///guide.ts",
    ]);
  });

  test("binds every form of import, and removes every form of export", async () => {
    const bundle = await bundled({
      [ENTRY]: lines(
        COMMENT,
        'import whole, * as all from "node:path";',
        'import plain, { join as joined, sep } from "node:path";',
        'import { named, "a name" as quoted } from "./other.ts";',
        TELL,
        "tell(whole === plain); tell(all.sep === sep); tell(joined(named, quoted));",
        'export { basename } from "node:path";',
        'export * from "node:url";',
        "export const kept = 1;",
        "export default class Kept {}",
        "tell(kept); tell(Kept.name);",
      ),
      "other.ts": lines(
        'const local = "b";',
        'export const named = "a";',
        'export { local as "a name" };',
      ),
    });

    expect(bundle.installed).toEqual(["path", "url"]);
    expect(await evaluated(bundle)).toEqual([true, true, "a/b", 1, "Kept"]);
  });

  test("names an installed module that it imports only for its effects", async () => {
    const { code, installed } = await bundled({
      [ENTRY]: 'import "aside";\n',
      "node_modules/aside/package.json": '{ "name": "aside", "main": "index.js" }',
      "node_modules/aside/index.js": "globalThis.aside = true;\n",
    });
    expect(installed).toEqual(["aside/index.js"]);
    expect(code).not.toContain("aside/index.js");
  });

  test("runs a CommonJS file, whose bundle has a default export of an expression", async () => {
    const bundle = await bundled({ [ENTRY]: 'tell("ran");\nmodule.exports = 1;\n' });
    expect(await evaluated(bundle)).toEqual(["ran"]);
  });
});

describe("what only Vite provides", () => {
  test.each(["env", "glob"])("refuses import.meta.%s", async (name) => {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    bundled({ [ENTRY]: `export const read = [import.meta.${name}];\n` }).then(resolve, resolve);
    expect(globalThis.String(await promise)).toContain(
      `uses import.meta.${name}, which only Vite provides`,
    );
  });

  test("accepts its stand-in names in strings, templates, and property names", async () => {
    const names = '"__viteEnv __viteGlob"';
    const bundle = await bundled({
      [ENTRY]: lines(
        TELL,
        `const names = { __viteEnv: ${names}, __viteGlob: \`${String.slice(1, -1)(names)}\` };`,
        "tell(names.__viteEnv === names.__viteGlob);",
        'tell("import.meta.env");',
      ),
    });
    expect(await evaluated(bundle)).toEqual([true, "import.meta.env"]);
  });
});
