import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SQL } from "bun";
import { Result, Schema, String } from "effect";
import {
  installedMajor,
  PROCESS_TIMEOUT_MS,
  runCli,
  runSample,
  samplePath,
} from "../samples.testkit.ts";
import { findPostgres } from "./binaries.ts";
import { connectTo } from "./connection.ts";
import { FOLDER_ENV } from "./data-folder.ts";
import { beginRun, dropGoneRuns, liveRuns, newRunId, RUN_LOCK, runPrefix } from "./run.ts";
import { ensureServer, stopServer } from "./server.ts";

const START_TIMEOUT_MS = 90_000;

const PgEnvReport = Schema.Struct({
  pg: Schema.Array(Schema.String),
  current: Schema.String,
  own: Schema.String,
});

const major = installedMajor();

const exists = async (sql: SQL, name: string): Promise<boolean> =>
  (await sql<Array<unknown>>`select 1 from pg_database where datname = ${name}`).length > 0;

test("a sample that asks for a database outside starship-test --postgres fails with the command to run", async () => {
  const run = await runSample("pgenv.sample.ts");
  expect(run.failed).toEqual(["reports its environment and its database"]);
  expect(run.output).toContain("starship-test --postgres");
});

describe.skipIf(major === undefined && (process.env.CI === undefined || process.env.CI === ""))(
  "a real server",
  () => {
    const scratch = join(tmpdir(), `starship-pg-${String.slice(0, 8)(crypto.randomUUID())}`);
    const host = join(scratch, "server");
    const clients: Array<SQL> = [];
    const connect = (): SQL => {
      const sql = connectTo(host, "postgres", 1);
      clients.push(sql);
      return sql;
    };
    const cli = (...args: ReadonlyArray<string>) =>
      runCli([`--postgres=${major}`, ...args], {
        env: {
          [FOLDER_ENV]: host,
          PGDATABASE: "postgres",
          PGPORT: "5433",
          STARSHIP_SAMPLE_OUT: join(scratch, "out"),
        },
      });

    beforeAll(() => ensureServer({ major, folder: host }), START_TIMEOUT_MS);
    afterEach(async () => {
      for (const sql of clients.splice(0)) {
        await sql.close();
      }
    });
    afterAll(() => {
      stopServer(host, findPostgres(major));
      rmSync(scratch, { recursive: true, force: true });
    }, START_TIMEOUT_MS);

    test("a later run finds the server up, and uses it", async () => {
      const pid = String.split(readFileSync(join(host, "data", "postmaster.pid"), "utf8"), "\n")[0];
      expect(await ensureServer({ major, folder: host })).toBe(host);
      expect(
        String.split(readFileSync(join(host, "data", "postmaster.pid"), "utf8"), "\n")[0],
      ).toBe(pid);
    });

    test("drops a gone run's databases, and keeps a running one's", async () => {
      const other = newRunId();
      const theirs = connect();
      await theirs`select pg_advisory_lock(hashtext(${RUN_LOCK}), hashtext(${other}))`;
      const name = `${runPrefix(other)}1`;
      await theirs.unsafe(`create database "${name}"`);
      const [backend] = await theirs<Array<{ pid: number }>>`select pg_backend_pid() as pid`;

      const mine = connect();
      expect(await dropGoneRuns(mine, newRunId())).not.toContain(other);
      expect(await exists(mine, name)).toBe(true);

      await mine`select pg_terminate_backend(${backend?.pid ?? 0}, 10000)`;
      expect(await dropGoneRuns(mine, newRunId())).toContain(other);
      expect(await exists(mine, name)).toBe(false);
    });

    test("a run holds its lock while it lives, and its end drops its databases and leaves a keyed template, the machine's", async () => {
      const run = await beginRun(host);
      const sql = connect();
      const [lock] = await sql<
        Array<{ free: boolean }>
      >`select pg_try_advisory_lock(hashtext(${RUN_LOCK}), hashtext(${run.id})) as free`;
      expect(lock?.free).toBe(false);
      expect(await liveRuns(host)).toBe(1);
      const own = `${runPrefix(run.id)}t_orders`;
      const keyed = `starship_k_orders_${run.id}`;
      await sql.unsafe(`create database "${own}"`);
      await sql.unsafe(`create database "${keyed}"`);
      await run.end();
      expect(await exists(sql, own)).toBe(false);
      expect(await exists(sql, keyed)).toBe(true);
      expect(await liveRuns(host)).toBe(0);
    });

    test(
      "starship-test --postgres gives each test databases of its own from templates set up once",
      async () => {
        const run = await cli(samplePath("databases.sample.ts"));
        expect(run.failed, run.output).toEqual([]);
        expect(run.passed).toHaveLength(8);
        expect(run.exitCode).toBe(0);
        const sql = connect();
        const left = await sql<
          Array<unknown>
        >`select datname from pg_database where datname like 'starship\\_r%'`;
        expect(left.length).toBe(0);
      },
      PROCESS_TIMEOUT_MS,
    );

    test(
      "bun test gets no PG* variable, so a database's URL reaches that database",
      async () => {
        const run = await cli(samplePath("pgenv.sample.ts"));
        expect(run.exitCode, run.output).toBe(0);
        const seen = Result.getOrThrow(
          Schema.decodeResult(Schema.fromJsonString(PgEnvReport))(
            readFileSync(join(scratch, "out"), "utf8"),
          ),
        );
        expect(seen.pg).toEqual([]);
        expect(seen.current).toBe(seen.own);
      },
      PROCESS_TIMEOUT_MS,
    );
  },
);
