import { Array, Option, Record, Result, Schema, String } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { enginePath } from "./engine/build.ts";
import { cacheIn } from "./engine/engine.testkit.ts";
import { inputsOf } from "./package-inputs.ts";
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

const STARSHIP_PACKAGE = resolve(import.meta.dir, "../..");
const scratch = scratchDirs();
afterAll(scratch.dispose);

const BASE_COMPILER_OPTIONS = {
  allowImportingTsExtensions: true,
  lib: ["es2024"],
  module: "preserve",
  moduleResolution: "bundler",
  noEmit: true,
  skipLibCheck: true,
  strict: true,
  types: [],
};

const BASE_CONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: BASE_COMPILER_OPTIONS,
  }),
);

const READS_FILES = lines(
  'import { existsSync, readFileSync } from "node:fs";',
  'import type { Age } from "./age.ts";',
  'export const read: Age = readFileSync("data/limit.txt", "utf8").length;',
  'export const isClosed = existsSync(new URL("../data/closed", import.meta.url));',
  adultOracle(),
);

const FILES = {
  "tsconfig.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      extends: "./config/base.json",
      include: ["src"],
    }),
  ),
  "config/base.json": BASE_CONFIG,
  "data/limit.txt": "18",
  "src/adult.ts": ADULT,
  "src/age.ts": "export type Age = number;\n",
  "src/adult.oracle.test.ts": READS_FILES,
};

const packageOf = (files: Readonly<Record<string, string>> = {}): string =>
  fixturePackage(scratch.make(), "@fixture/kept", { ...FILES, ...files });

type RunSettings = Omit<Parameters<typeof run>[1], "cwd">;

const bunLock = (packages: Readonly<Record<string, ReadonlyArray<unknown>>>): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      lockfileVersion: 2,
      packages,
    }),
  );

const worktreeOf = (root: string, parentDir?: string): string => {
  const other = parentDir === undefined ? scratch.make() : join(parentDir, "nested", "worktree");
  mkdirSync(other, { recursive: true });
  mkdirSync(join(other, "tmp"), { recursive: true });
  for (const name of Array.map(Record.keys(FILES), (file) => String.split(file, "/")[0] ?? "")) {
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

const reusesWithStderr = async (
  root: string,
  settings: RunSettings = {},
): Promise<{ readonly reused: boolean | undefined; readonly stderr: string }> => {
  const captured = capture();
  const { packages } = await run(root, { io: captured.io, cwd: root, ...settings });
  return { reused: packages[0]?.reused, stderr: captured.stderr() };
};

const checked = (packages: Awaited<ReturnType<typeof run>>["packages"]) =>
  Array.map(
    Array.filter(packages, ({ status }) => status !== "skipped"),
    ({ name, reused }) => [name, reused],
  );

const readyKey = async (root: string) => {
  const looked = await inputsOf({
    root,
    directory: root,
    judged: ["src/adult.oracle.test.ts", "src/adult.ts"],
    settings: ["--seed", "1"],
    env: {},
  });
  expect(looked.kind).toBe("ready");
  return looked.kind === "ready" ? looked.inputs : undefined;
};

const depPackage = (
  name: string,
  version: string,
  dependencies?: Readonly<Record<string, string>>,
) => {
  const manifest =
    dependencies === undefined
      ? { name, version, types: "index.d.ts", main: "index.js" }
      : { name, version, types: "index.d.ts", main: "index.js", dependencies };
  return {
    [`node_modules/${name}/package.json`]: Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(manifest),
    ),
    [`node_modules/${name}/index.d.ts`]: `export type Marker = "${name}@${version}";\n`,
    [`node_modules/${name}/index.js`]: `export const marker = "${name}@${version}";\n`,
  };
};

const workspaceOf = (): string => {
  const root = scratch.make();
  mkdirSync(join(root, "node_modules", "@stacbuild"), { recursive: true });
  symlinkSync(STARSHIP_PACKAGE, join(root, "node_modules", "@stacbuild", "starship"), "dir");
  writeFiles(root, {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@fixture/monorepo",
        private: true,
        workspaces: ["packages/*", "apps/*"],
      }),
    ),
    "bun.lock": bunLock({
      fees: ["fees@1.0.0", "", { dependencies: { tax: "1.0.0" } }, "sha512-fees-1"],
      tax: ["tax@1.0.0", "", {}, "sha512-tax-1"],
      tailwindcss: ["tailwindcss@4.0.0", "", {}, "sha512-tw-1"],
    }),
    ...depPackage("fees", "1.0.0", { tax: "1.0.0" }),
    ...depPackage("tax", "1.0.0"),
    "packages/a/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@fixture/a",
        private: true,
        type: "module",
        dependencies: { fees: "1.0.0" },
      }),
    ),
    "packages/a/tsconfig.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: BASE_COMPILER_OPTIONS,
        include: ["src"],
      }),
    ),
    "packages/a/src/adult.ts": `import type { Marker } from "fees";\nexport type Used = Marker;\n${ADULT}`,
    "packages/a/src/adult.oracle.test.ts": adultOracle(),
    "packages/b/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@fixture/b",
        private: true,
        type: "module",
      }),
    ),
    "packages/b/tsconfig.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: BASE_COMPILER_OPTIONS,
        include: ["src"],
      }),
    ),
    "packages/b/src/adult.ts": ADULT,
    "packages/b/src/adult.oracle.test.ts": adultOracle({ id: "b-adult-at-eighteen" }),
    "apps/web/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@fixture/web",
        private: true,
        dependencies: { tailwindcss: "4.0.0" },
      }),
    ),
  });
  return root;
};

describe("a result kept between runs", () => {
  test(
    "answers for a package that did not change, with the same report and a cold-cache miss reason on the first run",
    async () => {
      const root = packageOf();
      const firstCapture = capture();
      const first = await run(root, { io: firstCapture.io, cwd: root });
      const report = first.packages[0]?.report ?? "";
      const summary = readFileSync(report, "utf8");
      rmSync(join(root, "out"), { recursive: true });
      const secondCapture = capture();
      const second = await run(root, { io: secondCapture.io, cwd: root });

      expect(
        Array.map(first.packages, ({ status, reused, killed }) => [status, reused, killed]),
      ).toEqual([["passed", false, 2]]);
      expect(firstCapture.stderr()).toContain(
        "starship oracle: cache miss for @fixture/kept: no prior cached result",
      );
      expect(second.packages).toEqual(
        Array.map(first.packages, (each) => ({ ...each, reused: true })),
      );
      expect(readFileSync(report, "utf8")).toBe(summary);
      expect(
        String.match(/unchanged since an earlier run/g)(secondCapture.stdout()).pipe(
          Option.getOrNull,
        ),
      ).toHaveLength(1);
      expect(secondCapture.stderr()).not.toContain("cache miss");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is not used after a change to anything the result depends on, and reports why it missed",
    async () => {
      const root = packageOf();
      await reuses(root);
      const reasons: Record<string, string> = {};
      const answers: Record<string, ReadonlyArray<boolean | undefined>> = {};
      const cases: ReadonlyArray<readonly [string, Readonly<Record<string, string>>, string]> = [
        ["src/adult.ts", { "src/adult.ts": `${ADULT}\n` }, "sources changed"],
        [
          "src/adult.oracle.test.ts",
          { "src/adult.oracle.test.ts": `${READS_FILES}\n` },
          "sources changed",
        ],
        ["src/age.ts", { "src/age.ts": "export type Age = number | bigint;\n" }, "sources changed"],
        [
          "src/ambient.d.ts",
          { "src/ambient.d.ts": "declare const added: string;\n" },
          "sources changed",
        ],
        ["config/base.json", { "config/base.json": `${BASE_CONFIG}\n` }, "config changed"],
        ["data/limit.txt", { "data/limit.txt": "21" }, "read files changed"],
        ["data/closed", { "data/closed": "" }, "read files changed"],
      ];
      for (const [name, files, expectedReason] of cases) {
        writeFiles(root, files);
        const first = await reusesWithStderr(root);
        const second = await reusesWithStderr(root);
        answers[name] = [first.reused, second.reused];
        reasons[name] = expectedReason;
        expect(first.stderr).toContain(`cache miss for @fixture/kept: ${expectedReason}`);
      }
      const optionCases: ReadonlyArray<readonly [string, RunSettings, string]> = [
        ["seed", { seed: "2" }, "settings changed"],
        ["environment", { env: { ORACLE_LEVEL: "2" } }, "env changed"],
      ];
      for (const [name, settings, expectedReason] of optionCases) {
        await reuses(root);
        const first = await reusesWithStderr(root, settings);
        const second = await reusesWithStderr(root, settings);
        answers[name] = [first.reused, second.reused];
        reasons[name] = expectedReason;
        expect(first.stderr).toContain(`cache miss for @fixture/kept: ${expectedReason}`);
      }

      expect(new Set(Array.map(Record.values(answers), globalThis.String))).toEqual(
        new Set(["false,true"]),
      );
      expect(Record.keys(reasons)).toHaveLength(9);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is still used after unrelated lockfile, patch, root manifest, or non-program changes",
    async () => {
      const root = packageOf({
        "bun.lock": bunLock({ tailwindcss: ["tailwindcss@4.0.0", "", {}, "sha512-tw-1"] }),
      });
      await reuses(root);
      writeFiles(root, {
        "README.md": "# Kept\n",
        "data/other.txt": "1",
        "docs/a.ts": "",
        "bun.lock": bunLock({
          tailwindcss: ["tailwindcss@4.1.0", "", {}, "sha512-tw-2"],
          react: ["react@19.0.0", "", {}, "sha512-react-1"],
        }),
        "patches/react.patch": "unrelated patch",
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/kept",
            private: true,
            type: "module",
            scripts: { dev: "bun run dev" },
            devDependencies: { "@stacbuild/starship": "workspace:*", react: "19.0.0" },
            patchedDependencies: { "react@19.0.0": "patches/react.patch" },
          }),
        ),
      });

      expect(await reuses(root, { env: { TERM: "dumb" }, contexts: 3 })).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "invalidates only packages whose direct, transitive, lockfile-integrity, or patched dependencies changed",
    async () => {
      const root = workspaceOf();
      const engineKeyBefore = basename(dirname(await enginePath(root, cacheIn(root))));
      const first = await run(root, { io: capture().io, cwd: root });
      expect(checked(first.packages)).toEqual([
        ["@fixture/a", false],
        ["@fixture/b", false],
      ]);

      writeFiles(root, {
        "bun.lock": bunLock({
          fees: ["fees@1.0.0", "", { dependencies: { tax: "1.0.0" } }, "sha512-fees-1"],
          tax: ["tax@1.0.0", "", {}, "sha512-tax-1"],
          tailwindcss: ["tailwindcss@4.2.0", "", {}, "sha512-tw-2"],
          "lucide-react": ["lucide-react@1.0.0", "", {}, "sha512-lucide-1"],
        }),
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/monorepo",
            private: true,
            workspaces: ["packages/*", "apps/*"],
            scripts: { web: "bun run --cwd apps/web dev" },
            patchedDependencies: { "lucide-react@1.0.0": "patches/lucide.patch" },
          }),
        ),
        "patches/lucide.patch": "web-only patch",
        "apps/web/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/web",
            private: true,
            dependencies: { tailwindcss: "4.2.0", "lucide-react": "1.0.0" },
          }),
        ),
      });
      expect(basename(dirname(await enginePath(root, cacheIn(root))))).toBe(engineKeyBefore);
      const afterWebEdit = await run(root, { io: capture().io, cwd: root });
      expect(checked(afterWebEdit.packages)).toEqual([
        ["@fixture/a", true],
        ["@fixture/b", true],
      ]);

      writeFiles(root, {
        ...depPackage("fees", "1.0.1", { tax: "1.0.0" }),
        "bun.lock": bunLock({
          fees: ["fees@1.0.1", "", { dependencies: { tax: "1.0.0" } }, "sha512-fees-2"],
          tax: ["tax@1.0.0", "", {}, "sha512-tax-1"],
          tailwindcss: ["tailwindcss@4.2.0", "", {}, "sha512-tw-2"],
        }),
      });
      const directCapture = capture();
      const afterDirectBump = await run(root, { io: directCapture.io, cwd: root });
      expect(checked(afterDirectBump.packages)).toEqual([
        ["@fixture/a", false],
        ["@fixture/b", true],
      ]);
      expect(directCapture.stderr()).toContain(
        "starship oracle: cache miss for @fixture/a: dependencies changed",
      );
      expect(directCapture.stderr()).not.toContain("cache miss for @fixture/b");

      writeFiles(root, {
        ...depPackage("tax", "1.0.1"),
        "bun.lock": bunLock({
          fees: ["fees@1.0.1", "", { dependencies: { tax: "1.0.1" } }, "sha512-fees-2"],
          tax: ["tax@1.0.1", "", {}, "sha512-tax-2"],
          tailwindcss: ["tailwindcss@4.2.0", "", {}, "sha512-tw-2"],
        }),
      });
      const transitiveCapture = capture();
      const afterTransitiveBump = await run(root, { io: transitiveCapture.io, cwd: root });
      expect(checked(afterTransitiveBump.packages)).toEqual([
        ["@fixture/a", false],
        ["@fixture/b", true],
      ]);
      expect(transitiveCapture.stderr()).toContain(
        "starship oracle: cache miss for @fixture/a: dependencies changed",
      );
      expect(transitiveCapture.stderr()).not.toContain("cache miss for @fixture/b");

      writeFiles(root, {
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/monorepo",
            private: true,
            workspaces: ["packages/*", "apps/*"],
            patchedDependencies: { "tax@1.0.1": "patches/tax.patch" },
          }),
        ),
        "patches/tax.patch": "patch tax v1",
      });
      const patchCapture = capture();
      const afterPatch = await run(root, { io: patchCapture.io, cwd: root });
      expect(checked(afterPatch.packages)).toEqual([
        ["@fixture/a", false],
        ["@fixture/b", true],
      ]);
      expect(patchCapture.stderr()).toContain(
        "starship oracle: cache miss for @fixture/a: dependencies changed",
      );

      writeFiles(root, {
        "bun.lock": bunLock({
          fees: ["fees@1.0.1", "", { dependencies: { tax: "1.0.1" } }, "sha512-fees-2"],
          tax: ["tax@1.0.1", "", {}, "sha512-tax-2-republished"],
        }),
      });
      const afterIntegrityChange = await run(root, { io: capture().io, cwd: root });
      expect(checked(afterIntegrityChange.packages)).toEqual([
        ["@fixture/a", false],
        ["@fixture/b", true],
      ]);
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
    "is not used after allowEmbeddedSqlite starts to list the package",
    async () => {
      const root = packageOf();
      const sqlitePackages = ["@fixture/kept"];
      await reuses(root);

      expect(await reuses(root, { sqlitePackages: ["@fixture/other"] })).toBe(true);
      expect(await reuses(root, { sqlitePackages })).toBe(false);
      expect(await reuses(root, { sqlitePackages })).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "answers a --source run only for the same sources, until an oracle file that reaches them changes",
    async () => {
      const root = packageOf({
        "src/adult.ts": lines(
          'import { atLeast } from "./limit.ts";',
          "export function isAdult(age: number): boolean {",
          "  return atLeast(age, 18);",
          "}",
        ),
        "src/limit.ts": lines(
          "export function atLeast(value: number, limit: number): boolean {",
          "  return value >= limit;",
          "}",
        ),
      });
      const adult = { sources: ["src/adult.ts"] };
      const limit = { sources: ["src/limit.ts"] };

      for (const settings of [limit, adult, {}]) {
        expect([await reuses(root, settings), await reuses(root, settings)]).toEqual([false, true]);
      }
      expect(await reuses(root, limit)).toBe(true);

      writeFiles(root, { "src/adult.oracle.test.ts": `${READS_FILES}\n` });
      expect([await reuses(root, limit), await reuses(root, limit)]).toEqual([false, true]);

      writeFiles(root, { "data/limit.txt": "21" });
      expect(await reuses(root, limit)).toBe(false);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "checked on one baseline seed does not answer for more of them, of the package or of a file",
    async () => {
      const root = packageOf();
      await reuses(root, { baselineSeeds: 1 });
      const captured = capture();
      const { packages } = await run(root, { io: captured.io, cwd: root });

      expect([packages[0]?.reused, packages[0]?.reusedFiles ?? []]).toEqual([false, []]);
      expect(captured.stderr()).toContain("cache miss for @fixture/kept: settings changed");
      expect(await reuses(root)).toBe(true);
      expect(await reuses(root, { baselineSeeds: 5 })).toBe(true);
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
      const weak = String.replace(
        "min: 0, max: 120",
        "min: 30, max: 120",
      )(String.replace("build: () => 18", "build: () => 19")(READS_FILES));
      const scans = `void [...new Bun.Glob("*").scanSync("data")];\n${READS_FILES}`;
      const unlisted = Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          extends: "./config/base.json",
          files: ["src/age.ts"],
        }),
      );
      const answers = await Promise.all(
        Array.map(
          [
            { "src/adult.oracle.test.ts": weak },
            { "src/adult.oracle.test.ts": scans },
            { "tsconfig.json": unlisted },
          ],
          async (files) => {
            const root = packageOf(files);
            const firstCapture = capture();
            const { packages } = await run(root, { io: firstCapture.io, cwd: root });
            return [packages[0]?.status, await reuses(root), firstCapture.stderr()];
          },
        ),
      );

      expect(Array.map(answers, ([status, reused]) => [status, reused])).toEqual([
        ["failed", false],
        ["passed", false],
        ["passed", false],
      ]);
      expect(answers[2]?.[2]).toContain(
        "starship oracle: cache miss for @fixture/kept: tsconfig.json omits an oracle or source file",
      );
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "answers in another worktree of the machine even without a lockfile or at another directory depth",
    async () => {
      const root = packageOf();
      const env = { STARSHIP_CACHE_DIR: join(root, "cache") };
      await reuses(root, { env });
      const same = worktreeOf(root, scratch.make());
      const other = worktreeOf(root);
      writeFiles(other, { "data/limit.txt": "21" });

      expect(await reuses(same, { env })).toBe(true);
      expect(await reuses(other, { env })).toBe(false);
      expect(await reuses(other, { env })).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "travels from CI to every machine on one unified result key, and from no machine to CI",
    async () => {
      const remote = startRemoteCache();
      const local = remoteEnv(remote.url);
      const ci = { ...local, CI: "true", GITHUB_ACTIONS: "true", LANG: "C.UTF-8" };
      try {
        expect(await reuses(packageOf(), { env: local })).toBe(false);
        expect(remote.keys()).toEqual([]);

        const firstCi = packageOf();
        const secondCi = packageOf();
        const localMachine = packageOf();
        expect(await reuses(firstCi, { env: ci })).toBe(false);
        expect(await reuses(secondCi, { env: ci })).toBe(true);
        expect(await reuses(localMachine, { env: { ...local, LANG: "en_US.UTF-8" } })).toBe(true);
        expect(await reuses(packageOf(), { env: { ...ci, TURBO_FORCE: "true" } })).toBe(false);
      } finally {
        await remote.stop();
      }
    },
    E2E_TIMEOUT_MS,
  );
});

const CI = { CI: "true", GITHUB_ACTIONS: "true" };

const CHANGES: ReadonlyArray<readonly [string, Readonly<Record<string, string>>, RunSettings]> = [
  ["dependencies changed", depPackage("fees", "1.0.1"), {}],
  ["sources changed", { "src/adult.ts": `import "fees";\n${ADULT}\n` }, {}],
  ["config changed", { "config/base.json": `${BASE_CONFIG}\n` }, {}],
  ["settings changed", {}, { seed: "2" }],
  ["env changed", {}, { env: { ORACLE_LEVEL: "2" } }],
  [
    "sources, config changed",
    {
      "src/age.ts": "export type Age = number | bigint;\n",
      "config/base.json": `${BASE_CONFIG}\n`,
    },
    {},
  ],
];

const packageWithFees = (files: Readonly<Record<string, string>> = {}): string =>
  packageOf({
    ...depPackage("fees", "1.0.0"),
    "src/adult.ts": `import "fees";\n${ADULT}`,
    ...files,
  });

describe("the reason for a miss on a machine with an empty cache", () => {
  test(
    "names what changed since the results that CI uploaded",
    async () => {
      const remote = startRemoteCache();
      const env = { ...remoteEnv(remote.url), ...CI };
      try {
        const first = await reusesWithStderr(packageWithFees(), { env });
        expect(first.stderr).toContain("cache miss for @fixture/kept: no prior cached result");

        for (const [reason, files, settings] of CHANGES) {
          const missed = await reusesWithStderr(packageWithFees(files), {
            ...settings,
            env: { ...env, ...settings.env, TURBO_REMOTE_CACHE_READ_ONLY: "true" },
          });
          expect(missed.reused).toBe(false);
          expect(missed.stderr).toContain(`cache miss for @fixture/kept: ${reason}\n`);
        }
      } finally {
        await remote.stop();
      }
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "compares with the uploaded result that has the most in common",
    async () => {
      const remote = startRemoteCache();
      const env = { ...remoteEnv(remote.url), ...CI };
      const newer = { "config/base.json": `${BASE_CONFIG}\n` };
      try {
        await reuses(packageWithFees(), { env });
        await reuses(packageWithFees(newer), { env });
        const { stderr } = await reusesWithStderr(
          packageWithFees({ ...newer, ...depPackage("fees", "1.0.1") }),
          { env },
        );
        expect(stderr).toContain("cache miss for @fixture/kept: dependencies changed\n");
      } finally {
        await remote.stop();
      }
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "names what changed since the results in a restored cache folder",
    async () => {
      const root = packageWithFees();
      await reuses(root, { env: { STARSHIP_CACHE_DIR: join(root, "cache") } });

      for (const [reason, files, settings] of CHANGES.slice(0, 2)) {
        const fresh = packageWithFees(files);
        cpSync(join(root, "cache"), join(fresh, "restored"), { recursive: true });
        const { stderr } = await reusesWithStderr(fresh, {
          ...settings,
          env: { ...CI, STARSHIP_CACHE_DIR: join(fresh, "restored") },
        });
        expect(stderr).toContain(`cache miss for @fixture/kept: ${reason}\n`);
      }
    },
    E2E_TIMEOUT_MS,
  );
});

describe("package inputs", () => {
  test("tracks untyped runtime imports, their transitive deps, and installed tsconfig bases, while ignoring platform optional bindings and unused optional peers", async () => {
    const root = packageOf({
      "tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          extends: "@acme/tsconfig/base.json",
          include: ["src"],
        }),
      ),
      "node_modules/@acme/tsconfig/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@acme/tsconfig",
          version: "1.0.0",
        }),
      ),
      "node_modules/@acme/tsconfig/base.json": BASE_CONFIG,
      "node_modules/untyped-calc/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "untyped-calc",
          version: "1.0.0",
          main: "index.js",
          dependencies: { "untyped-sub": "1.0.0" },
          optionalDependencies: { "native-binding": "1.0.0" },
          peerDependencies: { react: "^19.0.0" },
          peerDependenciesMeta: { react: { optional: true } },
        }),
      ),
      "node_modules/untyped-calc/index.js":
        'import { delta } from "untyped-sub";\nexport const n = 1 + delta;\n',
      "node_modules/untyped-sub/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "untyped-sub",
          version: "1.0.0",
          main: "index.js",
        }),
      ),
      "node_modules/untyped-sub/index.js": "export const delta = 0;\n",
      "node_modules/native-binding/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "native-binding",
          version: "1.0.0",
          os: ["darwin"],
          cpu: ["arm64"],
        }),
      ),
      "src/ambient.d.ts": 'declare module "untyped-calc" { export const n: number; }\n',
      "src/adult.ts": `import { n } from "untyped-calc";\nvoid n;\n${ADULT}`,
    });

    const baseline = await readyKey(root);
    writeFiles(root, {
      "node_modules/native-binding/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "native-binding",
          version: "2.0.0",
          os: ["linux"],
          cpu: ["x64"],
        }),
      ),
      "node_modules/react/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "react",
          version: "19.0.0",
        }),
      ),
    });
    expect((await readyKey(root))?.key).toBe(baseline?.key);

    writeFiles(root, {
      "node_modules/untyped-sub/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "untyped-sub",
          version: "1.0.1",
          main: "index.js",
        }),
      ),
    });
    const afterTransitive = await readyKey(root);
    expect(afterTransitive?.key).not.toBe(baseline?.key);
    expect(afterTransitive?.parts.dependencies).not.toBe(baseline?.parts.dependencies);
    expect(afterTransitive?.parts.sources).toBe(baseline?.parts.sources);

    writeFiles(root, {
      "node_modules/@acme/tsconfig/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@acme/tsconfig",
          version: "1.0.1",
        }),
      ),
    });
    const afterTsconfigPkg = await readyKey(root);
    expect(afterTsconfigPkg?.key).not.toBe(afterTransitive?.key);
    expect(afterTsconfigPkg?.parts.dependencies).not.toBe(afterTransitive?.parts.dependencies);
  });
});
