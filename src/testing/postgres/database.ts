import { beforeAll } from "bun:test";
import { createHash } from "node:crypto";
import type { SQL } from "bun";
import type { Scope } from "effect";
import { Config, Effect, Function, Option, Result, Schema, String } from "effect";
import { connectTo, urlOf } from "./connection.ts";
import { RUN_ENV, runPrefix, SERVER_ENV } from "./run.ts";

const TEMPLATE_BUDGET_MS = 4 * 60_000;

const TEMPLATE_NAME = /^[a-z0-9_]{1,20}$/;

export class TestPostgresError extends Schema.TaggedError<
  TestPostgresError,
  { readonly brand: unique symbol }
>()("TestPostgresError", { message: Schema.String, cause: Schema.optional(Schema.Defect()) }) {}

export type Database = {
  readonly name: string;
  readonly url: string;
};

type Setup<E> = (database: Database) => Effect.Effect<void, E, Scope.Scope>;

export type Template<E = never> = {
  readonly name: string;
  readonly setup: Setup<E>;
  readonly key?: string | undefined;
};

export const template: {
  <E = never>(setup: Setup<E>, options?: { readonly key?: string }): (name: string) => Template<E>;
  <E = never>(name: string, setup: Setup<E>, options?: { readonly key?: string }): Template<E>;
} = Function.dual(
  (args) => typeof args[0] === "string",
  <E = never>(
    name: string,
    setup: Setup<E>,
    options: { readonly key?: string } = {},
  ): Template<E> => {
    if (!TEMPLATE_NAME.test(name)) {
      throw new Error(`A template's name is [a-z0-9_]{1,20}, not "${name}"`);
    }
    if (options.key === "") {
      throw new Error(`The key of template "${name}" is empty; pass a hash of what its setup runs`);
    }
    const made: Template<E> = { name, setup, key: options.key };
    try {
      beforeAll(() => Effect.runPromise(prepare(made)), TEMPLATE_BUDGET_MS);
    } catch {
      return made;
    }
    return made;
  },
);

export const templateName: {
  (run: string): (from: Template<unknown>) => string;
  (from: Template<unknown>, run: string): string;
} = Function.dual(2, (from: Template<unknown>, run: string): string => {
  if (from.key === undefined) {
    return `${runPrefix(run)}t_${from.name}`;
  }
  const hash = createHash("sha256")
    .update(
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([from.name, from.key]),
      ),
    )
    .digest("hex");
  return `starship_k_${from.name}_${String.slice(0, 16)(hash)}`;
});

type Admin = { readonly host: string; readonly run: string; readonly sql: SQL };

let admin: Admin | undefined;

const connect: Effect.Effect<Admin, TestPostgresError> = Effect.gen(function* () {
  if (admin !== undefined) {
    return admin;
  }
  const host = yield* Config.String(SERVER_ENV).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const run = yield* Config.String(RUN_ENV).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isNone(host) || host.value === "" || Option.isNone(run) || run.value === "") {
    return yield* TestPostgresError.make({
      message:
        "No test PostgreSQL in this run: run the tests with `starship-test --postgres`, which provides one.",
    });
  }
  admin = { host: host.value, run: run.value, sql: connectTo(host.value, "postgres") };
  return admin;
});

const query = <A>(what: string, run: () => Promise<A>): Effect.Effect<A, TestPostgresError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      TestPostgresError.make({ message: `${what} failed: ${globalThis.String(cause)}`, cause }),
  });

const ready = new Set<string>();

let count = 0;

const prepare = Effect.fn("prepare")(function* <E>(from: Template<E>) {
  const { host, run, sql } = yield* connect;
  const name = templateName(from, run);
  if (ready.has(name)) {
    return name;
  }
  let locking: Promise<unknown> = Promise.resolve();
  const session = yield* Effect.acquireRelease(
    query("Reserving a connection", () => sql.reserve()),
    (reserved) =>
      Effect.promise(async () => {
        await locking.catch(() => undefined);
        await reserved`select pg_advisory_unlock_all()`;
        await reserved.release();
      }),
  );
  const [backend] = yield* query(
    "Reading the session's process",
    () => session<Array<{ pid: number }>>`select pg_backend_pid() as pid`,
  );
  yield* Effect.tryPromise({
    try: (signal) => {
      signal.addEventListener(
        "abort",
        () => void sql`select pg_cancel_backend(${backend?.pid ?? 0})`.catch(() => undefined),
        { once: true },
      );
      locking = session`select pg_advisory_lock(hashtext(${name}))`;
      return locking;
    },
    catch: (cause) =>
      TestPostgresError.make({
        message: `Locking the template failed: ${globalThis.String(cause)}`,
        cause,
      }),
  });
  const [found] = yield* query(
    "Looking for the template",
    () =>
      session<
        Array<{ datallowconn: boolean }>
      >`select datallowconn from pg_database where datname = ${name}`,
  );
  if (found?.datallowconn !== false) {
    yield* query("Creating the template", async () => {
      await session.unsafe(`drop database if exists "${name}" with (force)`);
      await session.unsafe(`create database "${name}"`);
    });
    yield* Effect.scoped(from.setup({ name, url: urlOf(host, name) }));
    yield* query("Closing the template", async () => {
      await session.unsafe(`alter database "${name}" with allow_connections false`);
      await session`select pg_terminate_backend(pid, 5000) from pg_stat_activity where datname = ${name} and pid <> pg_backend_pid()`;
    });
  }
  ready.add(name);
  return name;
}, Effect.scoped);

export const database = Effect.fn("database")(function* <E = never>(
  from?: Template<E>,
): Effect.fn.Return<Database, TestPostgresError | E, Scope.Scope> {
  const { host, run, sql } = yield* connect;
  const source = from === undefined ? "template1" : yield* prepare(from);
  const name = `${runPrefix(run)}${process.pid}_${++count}`;
  yield* Effect.acquireRelease(
    query("Creating the test's database", () =>
      sql.unsafe(`create database "${name}" template "${source}"`),
    ),
    () => Effect.promise(() => sql.unsafe(`drop database if exists "${name}" with (force)`)),
  );
  return { name, url: urlOf(host, name) };
});
