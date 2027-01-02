import { describe, expect, test } from "bun:test";
import { Reporter } from "@acme/observability";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { ConfigProvider, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { waitlistRoutes } from "./waitlist";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const testRoutes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/test/advance",
    Effect.fnUntraced(function* (request) {
      yield* TestClock.adjust(Number(yield* request.text));
      return HttpServerResponse.empty();
    }),
  ),
  HttpRouter.add(
    "GET",
    "/test/outbox",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly body: string }>`SELECT body FROM waitlist_outbox`;
      return HttpServerResponse.text(`[${rows.map(({ body }) => body).join(",")}]`);
    }),
  ),
);

function harness({ seats = 2 }: { readonly seats?: number } = {}) {
  const reported: Array<unknown> = [];
  const infrastructure = Layer.mergeAll(
    TestClock.layer(),
    ConfigProvider.layer(ConfigProvider.fromUnknown({ WAITLIST_SEATS: seats })),
    SqliteClient.layer({ filename: ":memory:" }),
    SecureRandom.layerWebCrypto,
    Layer.succeed(Reporter, {
      exception: (error) =>
        Effect.sync(() => {
          reported.push(error);
        }),
    }),
  );
  const { handler } = HttpRouter.toWebHandler(
    Layer.mergeAll(waitlistRoutes, testRoutes).pipe(Layer.provideMerge(infrastructure)),
    { disableLogger: true },
  );
  const post = async (path: string, body: unknown, client = "10.0.0.1") => {
    const response = await handler(
      new Request(`http://acme.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-address": client },
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
      body: text === "" ? null : JSON.parse(text),
    };
  };
  return {
    reported,
    join: (email: string, client?: string) => post("/waitlist", { email }, client),
    invite: async (...emails: ReadonlyArray<string>) => {
      const { status, body } = await post("/waitlist/invites", { emails });
      expect(status).toBe(200);
      return body.invites;
    },
    redeem: (code: string) => post("/waitlist/redemptions", { code }),
    post,
    advance: (ms: number) => post("/test/advance", ms),
    outbox: async () =>
      (await handler(new Request("http://acme.test/test/outbox"))).json() as Promise<
        ReadonlyArray<{ readonly _tag: string; readonly email: string; readonly code: string }>
      >,
  };
}

describe("waitlist HTTP contract (LOCKED)", () => {
  test("a new person joins at the end of the waitlist", async () => {
    const api = harness();
    expect(await api.join("ada@acme.test")).toMatchObject({
      status: 201,
      body: { email: "ada@acme.test", position: 1 },
    });
    expect(await api.join("grace@acme.test")).toMatchObject({
      status: 201,
      body: { email: "grace@acme.test", position: 2 },
    });
  });

  test("joining again keeps the first position, whatever the case of the address", async () => {
    const api = harness();
    await api.join("ada@acme.test");
    await api.join("grace@acme.test");
    expect(await api.join("  Ada@ACME.test ")).toMatchObject({
      status: 200,
      body: { email: "ada@acme.test", position: 1 },
    });
  });

  test("a body without an email is a bad request", async () => {
    const api = harness();
    expect((await api.post("/waitlist", { name: "Ada" })).status).toBe(400);
    expect(api.reported).toEqual([]);
  });

  test("the sixth join of one client within a minute is refused", async () => {
    const api = harness();
    for (const name of ["a", "b", "c", "d", "e"]) {
      expect((await api.join(`${name}@acme.test`)).status).toBe(201);
    }
    await api.advance(20_000);
    expect(await api.join("f@acme.test")).toMatchObject({ status: 429, retryAfter: "40" });
    expect((await api.join("f@acme.test", "10.0.0.2")).status).toBe(201);
    await api.advance(40_000);
    expect(await api.join("g@acme.test")).toMatchObject({ status: 201, body: { position: 7 } });
  });

  test("inviting the same person twice returns one code and sends one event", async () => {
    const api = harness();
    await api.join("ada@acme.test");
    const [first] = await api.invite("ada@acme.test");
    const [second] = await api.invite("ADA@acme.test");
    expect(first).toMatchObject({ email: "ada@acme.test", status: "invited" });
    expect(second).toEqual({ ...first, status: "already-invited" });
    expect(await api.outbox()).toEqual([
      {
        _tag: "waitlist/invite.sent",
        email: "ada@acme.test",
        code: first.code,
        expiresAt: "1970-01-08T00:00:00.000Z",
      },
    ] as never);
  });

  test("only people on the waitlist get an invite", async () => {
    const api = harness();
    expect(await api.invite("eve@acme.test")).toEqual([
      { email: "eve@acme.test", status: "not-on-waitlist", code: null },
    ]);
  });

  test("invites stop when every seat is taken, and an expired invite frees its seat", async () => {
    const api = harness({ seats: 2 });
    for (const name of ["ada", "grace", "joan"]) await api.join(`${name}@acme.test`);
    const invites = await api.invite("ada@acme.test", "grace@acme.test", "joan@acme.test");
    expect(invites.map((invite: { readonly status: string }) => invite.status)).toEqual([
      "invited",
      "invited",
      "full",
    ]);
    expect((await api.redeem(invites[0].code)).status).toBe(200);
    await api.advance(7 * DAY);
    expect(await api.invite("joan@acme.test")).toMatchObject([{ status: "invited" }]);
    expect(await api.invite("grace@acme.test")).toMatchObject([{ status: "full" }]);
  });

  test("a code redeems once", async () => {
    const api = harness();
    await api.join("ada@acme.test");
    const [{ code }] = await api.invite("ada@acme.test");
    expect(await api.redeem(code)).toMatchObject({
      status: 200,
      body: { email: "ada@acme.test" },
    });
    expect(await api.redeem(code)).toMatchObject({ status: 409, body: { reason: "redeemed" } });
    expect(await api.redeem("nope")).toMatchObject({ status: 404, body: { reason: "unknown" } });
    expect(await api.invite("ada@acme.test")).toMatchObject([{ status: "redeemed", code }]);
    expect((await api.outbox()).map(({ _tag }) => _tag)).toEqual([
      "waitlist/invite.sent",
      "waitlist/invite.redeemed",
    ]);
  });

  test("a code expires seven days after its invite", async () => {
    const api = harness();
    await api.join("ada@acme.test");
    await api.join("grace@acme.test");
    const [ada, grace] = await api.invite("ada@acme.test", "grace@acme.test");
    await api.advance(7 * DAY - 1);
    expect((await api.redeem(ada.code)).status).toBe(200);
    await api.advance(1);
    expect(await api.redeem(grace.code)).toMatchObject({
      status: 410,
      body: { reason: "expired" },
    });
    const [again] = await api.invite("grace@acme.test");
    expect(again.status).toBe("invited");
    expect(again.code).not.toBe(grace.code);
  });
});
