import { describe, expect, test } from "bun:test";
import { type Account, Accounts } from "@acme/account";
import { Reporter } from "@acme/observability";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";
import { TestClock } from "effect/testing";
import { accountRoutes } from "./accounts";

const DAY = 24 * 60 * 60 * 1000;

const ACCOUNT: Account = {
  id: "acc-1",
  name: "Ada Studio",
  ownerEmail: "ada@acme.test",
  status: "active",
  members: 0,
  balanceCents: 0,
  renewsAt: null,
  closesAt: null,
};

const REFUSALS: ReadonlyArray<readonly [Partial<Account>, string]> = [
  [{ status: "suspended", balanceCents: 500, members: 2 }, "suspended"],
  [{ balanceCents: 500, members: 2 }, "balance-due"],
  [{ members: 2 }, "has-members"],
];

function harness(overrides: Partial<Account> = {}, saveDefect?: string) {
  let account: Account = { ...ACCOUNT, ...overrides };
  const reported: Array<unknown> = [];
  const infrastructure = Layer.mergeAll(
    TestClock.layer(),
    Layer.succeed(Accounts, {
      find: (id) => Effect.sync(() => (id === account.id ? Option.some(account) : Option.none())),
      save: (next) =>
        saveDefect === undefined
          ? Effect.sync(() => {
              account = next;
            })
          : Effect.die(new Error(saveDefect)),
    }),
    Layer.succeed(Reporter, {
      exception: (error, details) =>
        Effect.sync(() => {
          reported.push({ message: error instanceof Error ? error.message : error, ...details });
        }),
    }),
  );
  const { handler } = HttpRouter.toWebHandler(
    accountRoutes.pipe(Layer.provideMerge(infrastructure)),
    { disableLogger: true },
  );
  const send = async (method: string, path: string) => {
    const response = await handler(
      new Request(`http://acme.test${path}`, {
        method,
        headers: {
          authorization: "Bearer secret-1",
          referer: "https://acme.test/invite?to=grace@acme.test&key=acme_live_9",
        },
      }),
    );
    const text = await response.text();
    return { status: response.status, body: text === "" ? null : JSON.parse(text) };
  };
  return {
    reported,
    read: (id = "acc-1") => send("GET", `/accounts/${id}`),
    close: (id = "acc-1") => send("POST", `/accounts/${id}/closure`),
  };
}

describe("account HTTP contract (LOCKED)", () => {
  test("an unknown account is not found", async () => {
    const api = harness();
    expect((await api.read("acc-2")).status).toBe(404);
    expect((await api.close("acc-2")).status).toBe(404);
  });

  test("an account closes 14 days after its request", async () => {
    const api = harness();
    expect(await api.close()).toEqual({
      status: 200,
      body: {
        id: "acc-1",
        name: "Ada Studio",
        status: "closing",
        members: 0,
        balanceCents: 0,
        daysLeft: 14,
      },
    });
    expect((await api.read()).body).toMatchObject({ status: "closing", daysLeft: 14 });
  });

  test("an account stays open until the end of its paid period", async () => {
    expect((await harness({ renewsAt: 30 * DAY }).close()).body.daysLeft).toBe(30);
    expect((await harness({ renewsAt: 3 * DAY }).close()).body.daysLeft).toBe(14);
  });

  test("closing twice keeps the first closing date", async () => {
    const api = harness({ status: "closing", closesAt: 2 * DAY, balanceCents: 500 });
    expect(await api.close()).toMatchObject({ status: 200, body: { daysLeft: 2 } });
  });

  test.each(REFUSALS)("refuses to close %j", async (overrides, reason) => {
    const api = harness(overrides);
    expect(await api.close()).toEqual({ status: 409, body: { reason } });
    expect((await api.read()).body.status).toBe(overrides.status ?? "active");
    expect(api.reported).toEqual([]);
  });

  test("a failed save reports the crash without private data", async () => {
    const api = harness({}, "row for ada@acme.test is locked by acme_job_7");
    expect((await api.close()).status).toBe(500);
    expect(api.reported).toEqual([
      {
        message: "row for [email] is locked by [token]",
        tags: { operation: "closeAccount" },
        extra: {
          accountId: "acc-1",
          ownerEmail: "[private]",
          authorization: "[private]",
          referer: "https://acme.test/invite?to=[email]&key=[token]",
        },
      },
    ]);
  });
});
