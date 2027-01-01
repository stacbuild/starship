# Test Effect code with bun test

`@stacbuild/starship/testing` runs Effect tests on `bun test`. `@effect/vitest` cannot: it needs
Vitest. This guide writes a first test, turns on the real-time guard, and gives each test its own
PostgreSQL database. The harness needs no other package.

## Write an Effect test

```ts
// src/http/retry.contract.test.ts
import { expect } from "bun:test";
import { it } from "@stacbuild/starship/testing";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { fetchWithRetry } from "./retry.ts";

it.effect("retries after a minute", () =>
  Effect.gen(function* () {
    const result = yield* Effect.forkChild(fetchWithRetry("/orders"));
    yield* TestClock.adjust("1 minute");
    expect(yield* Fiber.join(result)).toBe("ok");
  }),
);
```

`it.effect(name, body, options?)` takes the options of Bun's `test`, such as `{ timeout: 1000 }`. Each
test gets:

- a `TestClock` that starts at 0 and moves only on `TestClock.adjust`;
- a `TestConsole`, which captures what the effect prints;
- a `Scope` that closes when the test ends.

A test that times out has its fiber interrupted, and its finalizers run before the next test
starts. A plain `bun:test` test that times out keeps running in the background.

## Run the tests with starship-test

Make `starship-test` the package's `test` script:

```json
{
  "scripts": { "test": "starship-test" }
}
```

It runs `bun test` and adds four things:

| Addition | Effect |
| :--- | :--- |
| The real-time guard | A test fails when the timers that fired while it ran asked for more than 100 ms in all. |
| A budget per file | A run fails when a test file takes longer than 60 s. Change it with `--file-budget=<seconds>`. |
| A limit on the run | A run still going after 300 s is killed. Change it with `--run-limit=<seconds>`. |
| Process cleanup | Every process a test starts is killed when the run ends, also when `starship-test` itself is killed. |

`starship-test` leaves `*.oracle.test.*` and `*.e2e.test.*` files to their own runners, and passes
when no test file is left. Every argument it does not know goes to `bun test`, such as a path, `-t`, or
`--parallel=4`. It exits with the status of `bun test`, 1 for a passed budget or limit, and 2 for a
flag it cannot read.

### What the guard counts

The guard counts timers in production code too. It covers `setTimeout` and `setInterval` (also from
`node:timers` and `node:timers/promises`), `scheduler.wait`, `Bun.sleep`, `Bun.sleepSync`,
`AbortSignal.timeout`, and Effect's live clock. The failure names the line that armed each timer:

```text
This test waited 150 ms for real time; the limit is 100 ms. Timers that fired:
  150 ms armed at src/http/poll.ts:12
```

- It adds up the delays asked for, not the time that passed, so a slow machine gives the same result.
- A timer that is cleared, fires after its test ended, or is unref'd does not count.
- Waiting for a process, a socket, or a database does not count.
- The `setTimeout` that Playwright and Patchright arm in their internal `_startNetworkIdleTimer` does not
  count, because it runs on every frame navigation, also when no test waits for `networkidle`. Explicit
  waits such as `page.waitForTimeout` still count.
- Timers armed in `beforeAll`, `afterAll`, or a `describe` block count for the hooks. The next test, or
  the end of the run, fails.
- Concurrent tests (`test.concurrent`, `--concurrent`) fail, because Bun does not say which of them
  armed a timer. Test files in parallel (`--parallel`) work.

To use the guard without `starship-test`, preload it in `bunfig.toml`:

```toml
[test]
preload = ["@stacbuild/starship/testing/guard"]
```

## Give each test a PostgreSQL database

Run the tests with `--postgres`. The default is PostgreSQL 18; `--postgres=17` picks another major
version.

```json
{
  "scripts": { "test": "starship-test --postgres" }
}
```

The machine needs that version's server programs (`initdb`, `pg_ctl`, `postgres`, `pg_isready`) and
`perl`. `starship-test` finds Homebrew, Debian, Red Hat, and Postgres.app installs, and the `PATH`.
`initdb` refuses to run as root, so a CI container needs another user. Without `--postgres`, Starship
loads no PostgreSQL code and looks for no server.

Declare a template once, and take a database per test:

```ts
// src/repo/orders.contract.test.ts
import { expect } from "bun:test";
import { it } from "@stacbuild/starship/testing";
import { database, template } from "@stacbuild/starship/testing/postgres";
import { Effect } from "effect";
import { migrate, migrationsHash } from "@acme/db/migrate";
import { insertOrder, listOrders } from "./orders.ts";

const migrated = template("orders", (db) => migrate(db.url), { key: migrationsHash() });

it.effect("lists the orders it stores", () =>
  Effect.gen(function* () {
    const db = yield* database(migrated);
    yield* insertOrder(db.url, { id: "a" });
    expect(yield* listOrders(db.url)).toEqual([{ id: "a" }]);
  }),
);
```

- `database(template?)` creates a database for the test and drops it when the test's scope closes. With
  a template, the database is a copy of it.
- `template(name, setup, { key }?)` runs `setup` once, before the file's tests, with 4 minutes of its
  own. Without a `key` the template lasts for one run. With a `key`, such as a hash of the migrations,
  it stays on the machine and later runs copy it, until the key changes.
- `setup` must cover everything the hash covers. A `key` that misses a migration serves the old schema.

`@stacbuild/starship/testing/postgres` is a real boundary for `starship/contract-boundary`, and
`starship/oracle-purity` keeps it out of oracle files. You list neither module in `Starship.oracle()`.

### The server

The first run starts one server per major version, and it stays up for later runs. It listens on a unix
socket in its own folder and on no port, so it clashes with no other PostgreSQL. Durability is off.

| Platform | Folder |
| :--- | :--- |
| macOS | `~/.cache/starship/postgres-<major>` |
| Linux | `/dev/shm/starship-<uid>-postgres-<major>` when 2 GB of memory is free there, else the folder above |
| Any | `STARSHIP_POSTGRES_DIR`, when it is set |

Each run holds a lock in the server and drops its databases when it ends. The next run drops what a
killed run left. `PG*` variables do not reach the tests, so a database's URL always wins.

To reset the server, stop it and delete its folder:

```sh
pg_ctl -D ~/.cache/starship/postgres-18/data -m fast stop
rm -rf ~/.cache/starship/postgres-18
```
