import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { remoteEnv, startRemoteCache } from "./remote-cache.testkit.ts";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";

const scratch = scratchDirs();
afterAll(scratch.dispose);

const BASE_CONFIG = JSON.stringify({
  compilerOptions: {
    allowImportingTsExtensions: true,
    lib: ["es2024"],
    module: "preserve",
    moduleResolution: "bundler",
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    types: [],
  },
});

const READS_FILES = lines(
  'import { existsSync, readFileSync } from "node:fs";',
  'import type { Age } from "./age.ts";',
  'export const read: Age = readFileSync("data/limit.txt", "utf8").length;',
  'export const isClosed = existsSync(new URL("../data/closed", import.meta.url));',
  adultOracle(),
);

const FILES = {
  "tsconfig.json": JSON.stringify({ extends: "./config/base.json", include: ["src"] }),
  "config/base.json": BASE_CONFIG,
  "data/limit.txt": "18",
  "src/adult.ts": ADULT,
  "src/age.ts": "export type Age = number;\n",
  "src/adult.oracle.test.ts": READS_FILES,
};

const packageOf = (files: Readonly<Record<string, string>> = {}): string =>
  fixturePackage(scratch.make(), "@fixture/kept", { ...FILES, ...files });

type RunSettings = Omit<Parameters<typeof run>[1], "cwd">;

const lockedPackage = (): string => packageOf({ "bun.lock": "one" });

const worktreeOf = (root: string): string => {
  const other = scratch.make();
  for (const name of Object.keys(FILES).map((file) => file.split("/")[0] ?? "")) {
    cpSync(join(root, name), join(other, name), { recursive: true });
  }
  cpSync(join(root, "package.json"), join(other, "package.json"));
  cpSync(join(root, "node_modules"), join(other, "node_modules"), { recursive: true });
  return other;
};

const reuses = async (root: string, settings: RunSettings = {}): Promise<boolean | undefined> => {
  const { packages } = await run(root, { io: capture().io, cwd: root, ...settings });
  return packages[0]?.reused;
};

describe("a result kept between runs", () => {
  test(
    "answers for a package that did not change, with the same report",
    async () => {
      const root = packageOf();
      const { io, stdout } = capture();
      const first = await run(root, { io, cwd: root });
      const report = first.packages[0]?.report ?? "";
      const summary = readFileSync(report, "utf8");
      rmSync(join(root, "out"), { recursive: true });
      const second = await run(root, { io, cwd: root });

      expect(first.packages.map(({ status, reused, killed }) => [status, reused, killed])).toEqual([
        ["passed", false, 2],
      ]);
      expect(second.packages).toEqual(first.packages.map((each) => ({ ...each, reused: true })));
      expect(readFileSync(report, "utf8")).toBe(summary);
      expect(stdout().match(/unchanged since an earlier run/g)).toHaveLength(1);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is not used after a change to anything the result depends on",
    async () => {
      const root = packageOf();
      await reuses(root);
      const answers: Record<string, ReadonlyArray<boolean | undefined>> = {};
      for (const [file, text] of Object.entries({
        "src/adult.ts": `${ADULT}\n`,
        "src/adult.oracle.test.ts": `${READS_FILES}\n`,
        "src/age.ts": "export type Age = number | bigint;\n",
        "src/ambient.d.ts": "declare const added: string;\n",
        "config/base.json": `${BASE_CONFIG}\n`,
        "data/limit.txt": "21",
        "data/closed": "",
        "bun.lock": "another version",
      })) {
        writeFiles(root, { [file]: text });
        answers[file] = [await reuses(root), await reuses(root)];
      }
      for (const [name, settings] of Object.entries({
        seed: { seed: "2" },
        environment: { env: { ORACLE_LEVEL: "2" } },
        recheck: { recheck: true },
      })) {
        answers[name] = [await reuses(root, settings), await reuses(root, settings)];
      }

      expect(new Set(Object.values(answers).map(String))).toEqual(new Set(["false,true"]));
      expect(Object.keys(answers)).toHaveLength(11);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is still used after a change to anything else",
    async () => {
      const root = packageOf();
      await reuses(root);
      writeFiles(root, { "README.md": "# Kept\n", "data/other.txt": "1", "docs/a.ts": "" });

      expect(await reuses(root, { env: { TERM: "dumb" }, contexts: 3 })).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "comes back with the files of an earlier state",
    async () => {
      const root = packageOf();
      await reuses(root);
      writeFiles(root, { "src/adult.ts": `${ADULT}\n` });
      await reuses(root);
      writeFiles(root, { "src/adult.ts": ADULT });

      expect(await reuses(root)).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "never replaces a run that asks to judge every mutant or only some",
    async () => {
      const root = packageOf();
      await reuses(root);

      expect(await reuses(root, { cache: false })).toBe(false);
      expect(await reuses(root, { exhaustive: true })).toBe(false);
      expect(await reuses(root, { only: "src/adult.ts:M1" })).toBe(false);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is not kept for a failing package, or when the engine cannot tell what it read",
    async () => {
      const weak = READS_FILES.replace("build: () => 18", "build: () => 19").replace(
        "min: 0, max: 120",
        "min: 30, max: 120",
      );
      const scans = `void [...new Bun.Glob("*").scanSync("data")];\n${READS_FILES}`;
      const unlisted = JSON.stringify({ extends: "./config/base.json", files: ["src/age.ts"] });
      const answers = await Promise.all(
        [
          { "src/adult.oracle.test.ts": weak },
          { "src/adult.oracle.test.ts": scans },
          { "tsconfig.json": unlisted },
        ].map(async (files) => {
          const root = packageOf(files);
          const { packages } = await run(root, { io: capture().io, cwd: root });
          return [packages[0]?.status, await reuses(root)];
        }),
      );

      expect(answers).toEqual([
        ["failed", false],
        ["passed", false],
        ["passed", false],
      ]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "answers in another worktree of the machine, and in none when that is on other files",
    async () => {
      const root = lockedPackage();
      const env = { STARSHIP_CACHE_DIR: join(root, "cache") };
      await reuses(root, { env });
      const same = worktreeOf(root);
      writeFiles(same, { "bun.lock": "one" });
      const other = worktreeOf(root);
      writeFiles(other, { "bun.lock": "one", "data/limit.txt": "21" });

      expect(await reuses(same, { env })).toBe(true);
      expect(await reuses(other, { env })).toBe(false);
      expect(await reuses(other, { env })).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "travels from CI to every machine, and from no machine to CI",
    async () => {
      const remote = startRemoteCache();
      const local = remoteEnv(remote.url);
      const ci = { ...local, CI: "true", GITHUB_ACTIONS: "true", LANG: "C.UTF-8" };
      try {
        expect(await reuses(lockedPackage(), { env: local })).toBe(false);
        expect(remote.keys()).toEqual([]);

        expect(await reuses(lockedPackage(), { env: ci })).toBe(false);
        expect(await reuses(lockedPackage(), { env: ci })).toBe(true);
        expect(await reuses(lockedPackage(), { env: { ...local, LANG: "en_US.UTF-8" } })).toBe(
          true,
        );
        expect(await reuses(lockedPackage(), { env: { ...ci, TURBO_FORCE: "true" } })).toBe(false);
      } finally {
        await remote.stop();
      }
    },
    E2E_TIMEOUT_MS,
  );
});
