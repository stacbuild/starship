import { afterAll, expect } from "bun:test";
import { SQL } from "bun";
import { Array, Effect, Exit, Fiber, String } from "effect";
import { it } from "../index.ts";
import type { Database } from "../postgres/index.ts";
import { connectTo, database, template, templateName } from "../postgres/index.ts";

const host = process.env.STARSHIP_TEST_POSTGRES ?? "";
const run = process.env.STARSHIP_TEST_RUN ?? "";
const thisProcess = `p${process.pid}`;

const connect = (db: Database) =>
  Effect.acquireRelease(
    Effect.sync(() => new SQL(db.url)),
    (sql) => Effect.promise(() => sql.close()),
  );

const tablesOf = (sql: SQL) =>
  Effect.promise(
    () =>
      sql<
        Array<{ name: string }>
      >`select tablename as name from pg_tables where schemaname = 'public' order by tablename`,
  ).pipe(Effect.map((rows) => Array.map(rows, (row) => row.name)));

let setups = 0;
const pulses = template("pulses", (db) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new SQL(db.url)),
    (sql) =>
      Effect.promise(async () => {
        setups++;
        await sql`create table pulse (id int primary key, beats int not null)`;
        await sql`insert into pulse values (1, 60)`;
      }),
    (sql) => Effect.promise(() => sql.close()),
  ),
);

const creates = (table: string) => (db: Database) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new SQL(db.url)),
    (sql) =>
      Effect.promise(async () => {
        await sql.unsafe(`create table ${table} (id int)`);
      }),
    (sql) => Effect.promise(() => sql.close()),
  );

const aB = template("a_b", creates("from_a_b"), { key: `c_${thisProcess}` });
const a = template("a", creates("from_a"), { key: `b_c_${thisProcess}` });
afterAll(async () => {
  const sql = connectTo(host, "postgres", 1);
  for (const keyed of [aB, a]) {
    await sql.unsafe(`drop database if exists "${templateName(keyed, run)}" with (force)`);
  }
  await sql.close();
});

let openAtClose: boolean | undefined;
const scoped = template("scoped", (db) =>
  Effect.acquireRelease(
    Effect.sync(() => new SQL(db.url)),
    (sql) =>
      Effect.promise(async () => {
        const [row] = await sql<
          Array<{ open: boolean }>
        >`select datallowconn as open from pg_database where datname = current_database()`;
        openAtClose = row?.open;
        await sql.close();
      }),
  ).pipe(Effect.asVoid),
);

const slow = template("slow", () => Effect.promise(() => Bun.spawn(["sleep", "1.5"]).exited));

it.effect("gives each test empty databases of its own", () =>
  Effect.gen(function* () {
    const firstDb = yield* database();
    const first = yield* connect(firstDb);
    const secondDb = yield* database();
    const second = yield* connect(secondDb);
    yield* Effect.promise(() => first`create table pulse (id int)`);
    const firstTables = yield* tablesOf(first);
    const secondTables = yield* tablesOf(second);
    expect(firstTables).toEqual(["pulse"]);
    expect(secondTables).toEqual([]);
  }),
);

it.effect("copies a template into each database, and sets it up once", () =>
  Effect.gen(function* () {
    const dbs = yield* Effect.all(
      globalThis.Array.from({ length: 4 }, () => database(pulses)),
      {
        concurrency: "unbounded",
      },
    );
    for (const db of dbs) {
      const sql = yield* connect(db);
      const rows = yield* Effect.promise(
        () => sql<Array<{ id: number; beats: number }>>`select id, beats from pulse order by id`,
      );
      expect([...rows]).toEqual([{ id: 1, beats: 60 }]);
    }
    expect(setups).toBe(1);
  }),
);

it.effect("drops a test's database when its scope closes", () =>
  Effect.gen(function* () {
    const db = yield* Effect.scoped(database());
    const admin = yield* connect({
      name: "postgres",
      url: String.replace(db.name, "postgres")(db.url),
    });
    const found = yield* Effect.promise(
      () => admin<Array<unknown>>`select 1 from pg_database where datname = ${db.name}`,
    );
    expect(found.length).toBe(0);
  }),
);

it.effect("sets up again a template whose setup failed", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const flaky = template("flaky", (db) =>
      ++attempts === 1 ? Effect.die(new Error("the first setup fails")) : creates("ok")(db),
    );
    const firstExit = yield* Effect.exit(database(flaky));
    expect(firstExit.pipe(Exit.isFailure)).toBe(true);
    const flakyDb = yield* database(flaky);
    const sql = yield* connect(flakyDb);
    const tables = yield* tablesOf(sql);
    expect(tables).toEqual(["ok"]);
    expect(attempts).toBe(2);
  }),
);

it.effect("keeps keyed templates apart whatever their names and keys hold", () =>
  Effect.gen(function* () {
    const dbAB = yield* database(aB);
    const sqlAB = yield* connect(dbAB);
    const tablesAB = yield* tablesOf(sqlAB);
    expect(tablesAB).toEqual(["from_a_b"]);
    const dbA = yield* database(a);
    const sqlA = yield* connect(dbA);
    const tablesA = yield* tablesOf(sqlA);
    expect(tablesA).toEqual(["from_a"]);
  }),
);

it.effect("closes the setup's own scope before it closes the template", () =>
  Effect.gen(function* () {
    yield* database(scoped);
    expect(openAtClose).toBe(true);
  }),
);

it.effect(
  "sets a template up before the file's tests, on a time of its own",
  () =>
    Effect.gen(function* () {
      const slowDb = yield* database(slow);
      const slowSql = yield* connect(slowDb);
      const slowTables = yield* tablesOf(slowSql);
      expect(slowTables).toEqual([]);
    }),
  { timeout: 1000 },
);

it.effect("a test that ends while it waits for a template's setup lets go of the wait", () =>
  Effect.gen(function* () {
    const waiting = template(`wait_${thisProcess}`, () => Effect.void);
    const name = templateName(waiting, run);
    const other = connectTo(host, "postgres", 1);
    yield* Effect.promise(() => other`select pg_advisory_lock(hashtext(${name}))`);
    const waiters = () =>
      other<Array<{ n: number }>>`
        select count(*)::int as n from pg_locks
        where locktype = 'advisory' and objsubid = 1 and not granted
          and objid = ((hashtext(${name})::bigint + 4294967296) % 4294967296)::oid`.then(
        ([row]) => row?.n ?? 0,
      );
    const test = yield* Effect.forkChild(database(waiting));
    yield* Effect.promise(async () => {
      let count = 0;
      while (count < 10_000 && (await waiters()) === 0) {
        count++;
      }
    });
    const before = yield* Effect.promise(waiters);
    expect(before).toBe(1);
    yield* Fiber.interrupt(test);
    const after = yield* Effect.promise(waiters);
    expect(after).toBe(0);
    yield* Effect.promise(() => other.close());
  }),
);
