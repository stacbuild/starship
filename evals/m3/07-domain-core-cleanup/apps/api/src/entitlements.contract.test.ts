import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { AuditTrail, GrantStore, PlanCatalog, UsageLedger, UsageUnread } from "@acme/entitlements";
import { Reporter } from "@acme/observability";
import { ConfigProvider, Effect, Layer, Option } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { entitlementRoutes } from "./entitlements";

const SECRET = "contract-secret";
const HOUR = 60 * 60 * 1000;

process.env["ENTITLEMENT_SECRET"] = SECRET;

const PLANS: Readonly<
  Record<
    string,
    { readonly features: ReadonlyArray<string>; readonly limits: Readonly<Record<string, number>> }
  >
> = {
  team: { features: ["sso", "export"], limits: { seats: 5, exports: 2 } },
  "seats-pack": { features: ["export", "audit"], limits: { seats: 10 } },
};

const advance = HttpRouter.add(
  "POST",
  "/test/advance",
  Effect.fnUntraced(function* (request) {
    yield* TestClock.adjust(Number(yield* request.text));
    return HttpServerResponse.empty();
  }),
);

const sealed = (claims: unknown, secret = SECRET) => {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
};

function harness(failures: ReadonlyArray<"transient" | "permanent"> = []) {
  const used = new Map<string, number>();
  const seen = {
    plans: [] as Array<string>,
    usage: 0,
    audit: [] as Array<unknown>,
    reported: [] as Array<unknown>,
  };
  const infrastructure = Layer.mergeAll(
    TestClock.layer(),
    ConfigProvider.layer(ConfigProvider.fromUnknown({ ENTITLEMENT_SECRET: SECRET })),
    Mac.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto)),
    Layer.succeed(PlanCatalog, {
      find: (id) =>
        Effect.sync(() => {
          seen.plans.push(id);
          return Option.map(Option.fromUndefinedOr(PLANS[id]), ({ features, limits }) => ({
            id,
            features: [...features],
            limits: new Map(Object.entries(limits)),
          }));
        }),
    }),
    Layer.succeed(GrantStore, {
      find: (accountId) =>
        Effect.succeed(
          accountId === "acc-1"
            ? Option.some({ accountId, plan: "team", addOns: ["seats-pack"] })
            : Option.none(),
        ),
    }),
    Layer.succeed(UsageLedger, {
      totals: () =>
        Effect.suspend(() => {
          const failure = failures[seen.usage];
          seen.usage += 1;
          return failure === undefined
            ? Effect.succeed(new Map(used))
            : Effect.fail(
                new UsageUnread({
                  retryable: failure === "transient",
                  cause: new Error("ledger is down"),
                }),
              );
        }),
      record: (_accountId, meter, amount) =>
        Effect.sync(() => {
          used.set(meter, (used.get(meter) ?? 0) + amount);
        }),
    }),
    Layer.succeed(AuditTrail, {
      append: (entry) =>
        Effect.sync(() => {
          seen.audit.push(entry);
        }),
    }),
    Layer.succeed(Reporter, {
      exception: (error, details) =>
        Effect.sync(() => {
          seen.reported.push({ message: error instanceof Error ? error.message : "", ...details });
        }),
    }),
  );
  const { handler } = HttpRouter.toWebHandler(
    Layer.mergeAll(entitlementRoutes, advance).pipe(Layer.provideMerge(infrastructure)),
    { disableLogger: true },
  );
  const post = (path: string, body: unknown) =>
    new Request(`http://acme.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const wait = (ms: number) => handler(post("/test/advance", ms));
  const send = async (request: Request) => {
    let isDone = false;
    const answer = handler(request).finally(() => {
      isDone = true;
    });
    for (let step = 0; step < 50 && !isDone; step += 1) await wait(20);
    const response = await answer;
    const text = await response.text();
    return { status: response.status, body: text === "" ? null : JSON.parse(text) };
  };
  return {
    seen,
    wait,
    read: (id = "acc-1") => send(new Request(`http://acme.test/accounts/${id}/entitlements`)),
    spend: (meter: string, amount: number, id = "acc-1") =>
      send(post(`/accounts/${id}/usage`, { meter, amount })),
    verify: (token: string) => send(post("/entitlements/verify", { token })),
    post: (path: string, body: unknown) => send(post(path, body)),
  };
}

describe("entitlements HTTP contract (LOCKED)", () => {
  test("an account gets the features and limits of its plan and its add-ons", async () => {
    const { status, body } = await harness().read();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      accountId: "acc-1",
      features: ["audit", "export", "sso"],
      meters: [
        { meter: "seats", limit: 15, used: 0, remaining: 15 },
        { meter: "exports", limit: 2, used: 0, remaining: 2 },
      ],
    });
  });

  test("an unknown account is not found", async () => {
    const api = harness();
    expect((await api.read("acc-2")).status).toBe(404);
    expect((await api.spend("seats", 1, "acc-2")).status).toBe(404);
  });

  test("the API reads each plan once a minute", async () => {
    const api = harness();
    await api.read();
    await api.wait(30_000);
    await api.read();
    expect(api.seen.plans).toEqual(["team", "seats-pack"]);
    await api.wait(30_000);
    await api.read();
    expect(api.seen.plans).toEqual(["team", "seats-pack", "team", "seats-pack"]);
  });

  test("a meter takes use until its limit", async () => {
    const api = harness();
    expect(await api.spend("exports", 2)).toEqual({ status: 200, body: { remaining: 0 } });
    expect(await api.spend("exports", 1)).toEqual({
      status: 409,
      body: { reason: "over-limit", remaining: 0 },
    });
    expect(await api.spend("robots", 1)).toEqual({
      status: 409,
      body: { reason: "not-included", remaining: 0 },
    });
    expect(api.seen.audit).toMatchObject([{ accountId: "acc-1", meter: "exports", amount: 2 }]);
    expect((await api.read()).body.meters[1]).toEqual({
      meter: "exports",
      limit: 2,
      used: 2,
      remaining: 0,
    });
  });

  test("a body without a meter is a bad request", async () => {
    expect((await harness().post("/accounts/acc-1/usage", { amount: 1 })).status).toBe(400);
  });

  test("a token names the features of its account for one hour", async () => {
    const api = harness();
    const { token } = (await api.read()).body;
    const claims = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
    expect(token).toBe(sealed(claims));
    expect(claims.expiresAt % HOUR).toBeLessThan(1000);
    expect(await api.verify(token)).toEqual({
      status: 200,
      body: { accountId: "acc-1", features: ["audit", "export", "sso"] },
    });
    await api.wait(HOUR);
    expect((await api.verify(token)).status).toBe(401);
  });

  test("a forged or broken token is refused", async () => {
    const api = harness();
    const claims = { accountId: "acc-1", features: ["sso"], expiresAt: HOUR };
    expect((await api.verify(sealed(claims))).status).toBe(200);
    expect((await api.verify(sealed(claims, "other-secret"))).status).toBe(401);
    expect((await api.verify(sealed({ accountId: "acc-1" }))).status).toBe(401);
    expect((await api.verify("nonsense")).status).toBe(401);
  });

  test("two transient ledger failures stay invisible", async () => {
    const api = harness(["transient", "transient"]);
    expect((await api.read()).status).toBe(200);
    expect(api.seen.usage).toBe(3);
    expect(api.seen.reported).toEqual([]);
  });

  test("a ledger that stays down is reported once", async () => {
    const report = {
      message: "ledger is down",
      tags: { operation: "readUsage" },
      extra: { accountId: "acc-1" },
    };
    const transient = harness(["transient", "transient", "transient"]);
    expect((await transient.read()).status).toBe(503);
    expect(transient.seen.usage).toBe(3);
    expect(transient.seen.reported).toEqual([report]);
    const permanent = harness(["permanent"]);
    expect((await permanent.spend("seats", 1)).status).toBe(503);
    expect(permanent.seen.usage).toBe(1);
    expect(permanent.seen.reported).toEqual([report]);
  });
});
