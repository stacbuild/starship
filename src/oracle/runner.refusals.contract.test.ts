import { Array, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { checksAsked } from "./engine/engine.testkit.ts";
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

afterEach(() => {
  scratch.dispose();
});

type AdultInDatabase = {
  readonly head?: string;
  readonly call: string;
};

const adultInDatabase = ({ head = "", call }: AdultInDatabase): string =>
  `${head}\n${String.replace('    observe("adult", isAdult(age));', `    ${call};\n    observe("adult", isAdult(age));`)(adultOracle())}`;

const adultPackage = (root: string, oracle: string): string =>
  fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": oracle,
  });

const IN_MEMORY_SQLITE: ReadonlyArray<AdultInDatabase & { readonly name: string }> = [
  {
    name: "bun:sqlite",
    head: 'import { Database } from "bun:sqlite";',
    call: 'new Database(":memory:").query("select 1").get()',
  },
  {
    name: "node:sqlite",
    head: 'import { DatabaseSync } from "node:sqlite";',
    call: 'new DatabaseSync(":memory:").close()',
  },
  { name: "Bun.SQL", call: 'void new Bun.SQL("sqlite://:memory:")' },
];

const DESERIALIZED = {
  name: "bun:sqlite",
  head: 'import { Database } from "bun:sqlite";',
  call: "void Database.deserialize(new Uint8Array(0))",
};

const OPENED: ReadonlyArray<AdultInDatabase & { readonly name: string }> = [
  { name: "Bun.SQL", call: 'void new Bun.SQL("postgres://localhost:9/orders")' },
  {
    name: "Bun.SQL",
    head: 'import { SQL } from "bun";',
    call: 'void new SQL("postgres://localhost:9/orders")',
  },
  { name: "Bun.sql", call: "void Bun.sql`select 1`" },
  { name: "Bun.sql", call: 'void Bun.sql.unsafe("select 1")' },
  { name: "Bun.redis", call: 'void Bun.redis.get("order")' },
  { name: "Bun.RedisClient", call: 'void new Bun.RedisClient("redis://localhost:9")' },
];

const LOOKED_UP: ReadonlyArray<AdultInDatabase & { readonly name: string }> = [
  {
    name: "dns.lookup",
    head: 'import { lookup } from "node:dns";',
    call: 'lookup("localhost", () => undefined)',
  },
  {
    name: "dns/promises.resolve4",
    head: 'import { resolve4 } from "node:dns/promises";',
    call: 'void resolve4("localhost")',
  },
  { name: "Bun.dns.lookup", call: 'void Bun.dns.lookup("localhost")' },
];

describe("runOracle keeps databases and DNS out of an oracle", () => {
  test.each([...OPENED, ...IN_MEMORY_SQLITE, DESERIALIZED, ...LOOKED_UP])(
    "refuses $call with exit code 2",
    async ({ name, ...body }) => {
      const root = scratch.make();
      const pkg = adultPackage(root, adultInDatabase(body));
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(2);
      const [refused, fix] = result.packages[0]?.problems ?? [];
      expect(refused).toStartWith("refused: ");
      expect(refused).toContain(`(${name})`);
      expect(fix).toContain("*.contract.test.ts");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "refuses PGlite, which runs Postgres in the process",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(
        root,
        adultInDatabase({
          head: 'import { PGlite } from "@electric-sql/pglite";',
          call: "void new PGlite()",
        }),
      );
      writeFiles(join(pkg, "node_modules/@electric-sql/pglite"), {
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@electric-sql/pglite",
            version: "0.4.0",
            type: "module",
            exports: "./dist/index.js",
          }),
        ),
        "dist/index.js": "export class PGlite {}\n",
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(2);
      expect(result.packages[0]?.problems[0]).toContain("opens a database (PGlite)");
    },
    E2E_TIMEOUT_MS,
  );

  test.each(IN_MEMORY_SQLITE)(
    "lets a package that allowEmbeddedSqlite lists run $call",
    async (body) => {
      const root = scratch.make();
      const pkg = adultPackage(root, adultInDatabase(body));
      const result = await run(root, {
        cwd: pkg,
        io: capture().io,
        sqlitePackages: ["@fixture/adult"],
      });
      expect(result.packages[0]?.problems).toEqual([]);
      expect(result.exitCode).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "still refuses Postgres in a package that allowEmbeddedSqlite lists",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(
        root,
        adultInDatabase({ call: 'void new Bun.SQL("postgres://localhost:9/orders")' }),
      );
      const result = await run(root, {
        cwd: pkg,
        io: capture().io,
        sqlitePackages: ["@fixture/adult"],
      });
      expect(result.exitCode).toBe(2);
      expect(result.packages[0]?.problems[0]).toContain("opens a database (Bun.SQL)");
    },
    E2E_TIMEOUT_MS,
  );
});

describe("runOracle refuses a package or fails its oracle before judging mutants", () => {
  test(
    "fails when a calibration's wrong answer passes the check",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle({ corrupt: "o.value" }),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.provisional).toBe(true);
      expect(
        Array.map(result.packages[0]?.failures ?? [], (failure) => [failure.kind, failure.test]),
      ).toEqual([["calibration", "adult-at-eighteen > calibration: flipped answer"]]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "does not resolve a package the host left undeclared for production code, only the oracle toolchain",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": lines(
          'import { createRequire } from "node:module";',
          "const load = createRequire(import.meta.url);",
          'export const bench: unknown = load("tinybench");',
          ADULT,
        ),
        "src/adult.oracle.test.ts": adultOracle(),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.failures).toMatchObject([
        { file: "src/adult.oracle.test.ts", kind: "load" },
      ]);
      expect(result.packages[0]?.failures[0]?.detail).toContain("Cannot find module 'tinybench'");
    },
    E2E_TIMEOUT_MS,
  );

  test.each([
    {
      does: "starts a request",
      body: String.replace(
        "driver: (age, observe)",
        "driver: async (age, observe)",
      )(
        String.replace(
          '    observe("adult", isAdult(age));',
          '    await fetch("http://localhost:9/age");\n    observe("adult", isAdult(age));',
        )(adultOracle()),
      ),
      says: "fetch",
    },
    {
      does: "imports Vitest",
      body: `import { vi } from "vitest";\nvoid vi;\n${adultOracle()}`,
      says: "Vitest",
    },
    {
      does: "reads import.meta.env",
      body: `void import.meta.env.MODE;\n${adultOracle()}`,
      says: "import.meta.env",
    },
  ])(
    "refuses an oracle file that $does, naming the file and a way out",
    async ({ body, says }) => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": body,
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(2);
      expect(result.packages[0]?.status).toBe("refused");
      const [refused = "", fix = ""] = result.packages[0]?.problems ?? [];
      expect(refused).toStartWith("refused: ");
      expect(refused).toContain("src/adult.oracle.test.ts");
      expect(refused).toContain(says);
      expect(fix).toStartWith("fix: ");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "refuses the fake clock of @tanstack/oracles, and names Effect's TestClock",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": lines(
          'import { useOracleClock } from "@tanstack/oracles";',
          String.replace(
            '    observe("adult", isAdult(age));',
            '    useOracleClock();\n    observe("adult", isAdult(age));',
          )(adultOracle()),
        ),
      });
      mkdirSync(join(pkg, "node_modules/@tanstack"));
      symlinkSync(
        dirname(Bun.resolveSync("@tanstack/oracles/package.json", import.meta.dir)),
        join(pkg, "node_modules/@tanstack/oracles"),
      );
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(2);
      const [refused, fix] = result.packages[0]?.problems ?? [];
      expect(refused).toContain("useOracleClock");
      expect(fix).toContain("runOracleEffect");
    },
    E2E_TIMEOUT_MS,
  );

  test("refuses a package with no source to mutate, before asking the engine", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "lib/adult.oracle.test.ts": adultOracle({ owns: "lib/missing.ts#isAdult" }),
    });
    const result = await run(root, { cwd: pkg, io: capture().io, fake: {} });
    expect(checksAsked(pkg)).toEqual([]);
    expect(result.exitCode).toBe(2);
    expect(result.packages[0]?.status).toBe("refused");
    expect(result.packages[0]?.problems[0]).toContain("no source to mutate");
  });

  test("refuses a target that is neither a package directory nor a workspace package name", async () => {
    const root = scratch.make();
    const result = await run(root, { cwd: root, targets: ["@fixture/unknown"], io: capture().io });
    expect(result.exitCode).toBe(2);
    expect(result.packages[0]?.problems[0]).toContain("@fixture/unknown");
  });
});
