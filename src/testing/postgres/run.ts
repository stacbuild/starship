import { Function, String } from "effect";
import type { SQL } from "bun";
import { connectTo } from "./connection.ts";

export const RUN_LOCK = "starship-run";

export const SERVER_ENV = "STARSHIP_TEST_POSTGRES";

export const RUN_ENV = "STARSHIP_TEST_RUN";

const RUN_DATABASE = /^starship_(r[0-9a-z]+)_/;

export const newRunId = (): string =>
  `r${Date.now().toString(36)}${String.padStart(
    4,
    "0",
  )(Math.floor(Math.random() * 36 ** 4).toString(36))}`;

export const runPrefix = (id: string): string => `starship_${id}_`;

async function dropAll(sql: SQL, names: ReadonlyArray<string>): Promise<void> {
  for (const name of names) {
    await sql.unsafe(`drop database if exists "${name}" with (force)`);
  }
}

async function databasesByRun(sql: SQL): Promise<Map<string, Array<string>>> {
  const rows = await sql<
    Array<{ datname: string }>
  >`select datname from pg_database where datname like 'starship\\_r%' order by datname`;
  const byRun = new Map<string, Array<string>>();
  for (const { datname } of rows) {
    const id = RUN_DATABASE.exec(datname)?.[1];
    if (id !== undefined) {
      byRun.set(id, [...(byRun.get(id) ?? []), datname]);
    }
  }
  return byRun;
}

export const dropGoneRuns: {
  (own: string): (sql: SQL) => Promise<Array<string>>;
  (sql: SQL, own: string): Promise<Array<string>>;
} = Function.dual(2, async (sql: SQL, own: string): Promise<Array<string>> => {
  const byRun = await databasesByRun(sql);
  byRun.delete(own);
  const gone: Array<string> = [];
  for (const [id, names] of byRun) {
    const [lock] = await sql<
      Array<{ free: boolean }>
    >`select pg_try_advisory_lock(hashtext(${RUN_LOCK}), hashtext(${id})) as free`;
    if (lock?.free !== true) {
      continue;
    }
    try {
      await dropAll(sql, names);
      gone.push(id);
    } finally {
      await sql`select pg_advisory_unlock(hashtext(${RUN_LOCK}), hashtext(${id}))`;
    }
  }
  return gone;
});

export async function liveRuns(host: string): Promise<number> {
  const sql = connectTo(host, "postgres", 1);
  try {
    const [row] = await sql<Array<{ runs: number }>>`
      select count(*)::int as runs from pg_locks
      where locktype = 'advisory' and objsubid = 2 and granted
        and classid = ((hashtext(${RUN_LOCK})::bigint + 4294967296) % 4294967296)::oid`;
    return row?.runs ?? 0;
  } finally {
    await sql.close();
  }
}

export type Run = {
  readonly id: string;
  readonly dropped: ReadonlyArray<string>;
  readonly end: () => Promise<void>;
};

export const beginRun: {
  (host: string, id?: string): Promise<Run>;
  (id?: string): (host: string) => Promise<Run>;
} = Function.dual(
  (args) => args.length >= 1,
  async (host: string, id: string = newRunId()): Promise<Run> => {
    const sql = connectTo(host, "postgres", 1);
    await sql`select pg_advisory_lock(hashtext(${RUN_LOCK}), hashtext(${id}))`;
    const dropped = await dropGoneRuns(sql, id);
    return {
      id,
      dropped,
      end: async () => {
        try {
          await dropAll(sql, (await databasesByRun(sql)).get(id) ?? []);
        } finally {
          await sql.close();
        }
      },
    };
  },
);
