import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveTsconfig, tsconfigResolver } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-tsconfig-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const json = (value: unknown): string => JSON.stringify(value);

describe("resolveTsconfig", () => {
  test("merges an extends chain child over parent, replaces arrays, and names the file that set each key", () => {
    const repo = makeRepo({
      "base.json": json({
        compilerOptions: { strict: true, lib: ["es2024", "dom"], noUncheckedIndexedAccess: true },
      }),
      "tooling/mid.json": json({
        extends: "../base",
        compilerOptions: { lib: ["es2024"], noUncheckedIndexedAccess: false },
      }),
      "apps/web/tsconfig.json": json({
        extends: "../../tooling/mid.json",
        compilerOptions: { noUncheckedIndexedAccess: true },
      }),
    });

    expect(resolveTsconfig(repo, "apps/web/tsconfig.json")).toEqual({
      file: "apps/web/tsconfig.json",
      options: { strict: true, lib: ["es2024"], noUncheckedIndexedAccess: true },
      origins: {
        strict: "base.json",
        lib: "tooling/mid.json",
        noUncheckedIndexedAccess: "apps/web/tsconfig.json",
      },
      paths: undefined,
      isSolution: false,
      references: [],
    });
  });

  test("applies an extends array left to right, so the last base wins a shared key", () => {
    const repo = makeRepo({
      "a.json": json({ compilerOptions: { strict: false, isolatedModules: true } }),
      "b.json": json({ compilerOptions: { strict: true } }),
      "tsconfig.json": json({ extends: ["./a.json", "./b.json"] }),
      "reversed/tsconfig.json": json({ extends: ["../b.json", "../a.json"] }),
    });

    expect(resolveTsconfig(repo, "tsconfig.json")).toMatchObject({
      options: { strict: true, isolatedModules: true },
      origins: { strict: "b.json", isolatedModules: "a.json" },
    });
    expect(resolveTsconfig(repo, "reversed/tsconfig.json")).toMatchObject({
      options: { strict: false },
      origins: { strict: "a.json" },
    });
  });

  test("resolves package specs through exports, then spec.json, then spec/tsconfig.json", () => {
    const repo = makeRepo({
      "node_modules/@acme/exported/package.json": json({
        name: "@acme/exported",
        exports: { "./base.json": "./configs/strict.json" },
      }),
      "node_modules/@acme/exported/configs/strict.json": json({
        compilerOptions: { strict: true },
      }),
      "node_modules/@acme/suffixed/package.json": json({ name: "@acme/suffixed" }),
      "node_modules/@acme/suffixed/node.json": json({ compilerOptions: { isolatedModules: true } }),
      "node_modules/@acme/folder/package.json": json({ name: "@acme/folder" }),
      "node_modules/@acme/folder/tsconfig.json": json({
        compilerOptions: { noImplicitOverride: true },
      }),
      "tsconfig.json": json({
        extends: ["@acme/exported/base.json", "@acme/suffixed/node", "@acme/folder"],
      }),
    });

    expect(resolveTsconfig(repo, "tsconfig.json")).toMatchObject({
      options: { strict: true, isolatedModules: true, noImplicitOverride: true },
      origins: {
        strict: "node_modules/@acme/exported/configs/strict.json",
        isolatedModules: "node_modules/@acme/suffixed/node.json",
        noImplicitOverride: "node_modules/@acme/folder/tsconfig.json",
      },
    });
  });

  test("reads comments and trailing commas as JSONC", () => {
    const repo = makeRepo({
      "tsconfig.json": [
        "{",
        "  // the floor",
        '  "compilerOptions": {',
        "    /* every flag */",
        '    "strict": true,',
        "  },",
        "}",
      ].join("\n"),
    });

    expect(resolveTsconfig(repo, "tsconfig.json")).toMatchObject({ options: { strict: true } });
  });

  test("fails a cycle, an unresolvable extends, a missing file, invalid JSONC, and a malformed extends", () => {
    const repo = makeRepo({
      "a.json": json({ extends: "./b.json" }),
      "b.json": json({ extends: "./a" }),
      "cyclic/tsconfig.json": json({ extends: "../a.json" }),
      "lost/tsconfig.json": json({ extends: "@acme/missing/base.json" }),
      "broken/tsconfig.json": "{ nope",
      "malformed/tsconfig.json": json({ extends: 3 }),
    });
    const resolve = tsconfigResolver(repo);

    expect(resolve("cyclic/tsconfig.json")).toEqual({
      file: "cyclic/tsconfig.json",
      error: "extends cycle: a.json -> b.json -> a.json",
    });
    expect(resolve("lost/tsconfig.json")).toEqual({
      file: "lost/tsconfig.json",
      error: 'lost/tsconfig.json extends "@acme/missing/base.json", which does not resolve',
    });
    expect(resolve("gone/tsconfig.json")).toEqual({
      file: "gone/tsconfig.json",
      error: "gone/tsconfig.json does not exist",
    });
    const broken = resolve("broken/tsconfig.json");
    expect("error" in broken ? broken.error : "").toStartWith(
      "broken/tsconfig.json is not valid JSONC",
    );
    const malformed = resolve("malformed/tsconfig.json");
    expect("error" in malformed ? malformed.error : "").toStartWith(
      "malformed/tsconfig.json has an unreadable extends or compilerOptions",
    );
  });

  test("exposes paths relative to the file that sets them, or to baseUrl when one is set", () => {
    const repo = makeRepo({
      "tooling/base.json": json({ compilerOptions: { paths: { "~/*": ["./src/*"] } } }),
      "apps/web/tsconfig.json": json({ extends: "../../tooling/base.json" }),
      "apps/api/tsconfig.json": json({
        extends: "../../tooling/base.json",
        compilerOptions: { baseUrl: "./lib" },
      }),
    });

    expect(resolveTsconfig(repo, "apps/web/tsconfig.json")).toMatchObject({
      paths: { base: "tooling", mappings: { "~/*": ["./src/*"] } },
    });
    expect(resolveTsconfig(repo, "apps/api/tsconfig.json")).toMatchObject({
      paths: { base: "apps/api/lib", mappings: { "~/*": ["./src/*"] } },
    });
  });
});
