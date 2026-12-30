import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigProvider, Effect } from "effect";
import { serve } from "./main";

process.env["ENTITLEMENT_SECRET"] = "contract-secret";

const seed = (filename: string) => {
  const db = new Database(filename);
  db.run("INSERT INTO plan_features VALUES ('team', 'sso'), ('seats-pack', 'audit')");
  db.run("INSERT INTO plan_limits VALUES ('team', 'seats', 5), ('seats-pack', 'seats', 10)");
  db.run("INSERT INTO grants VALUES ('acc-1', 'seats-pack', 1), ('acc-1', 'team', 0)");
  db.close();
};

describe("entitlements server contract (LOCKED)", () => {
  test("reads and spends what the database holds", async () => {
    const directory = mkdtempSync(join(tmpdir(), "entitlements-"));
    const filename = join(directory, "entitlements.sqlite");
    const env = { PORT: "0", DATABASE_FILE: filename, ENTITLEMENT_SECRET: "contract-secret" };
    const talk = async (origin: URL) => {
      const read = () => fetch(new URL("/accounts/acc-1/entitlements", origin));
      expect((await read()).status).toBe(404);
      seed(filename);
      const spent = await fetch(new URL("/accounts/acc-1/usage", origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ meter: "seats", amount: 6 }),
      });
      expect(await spent.json()).toEqual({ remaining: 9 });
      expect(await (await read()).json()).toMatchObject({
        accountId: "acc-1",
        features: ["audit", "sso"],
        meters: [{ meter: "seats", limit: 15, used: 6, remaining: 9 }],
      });
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const { url } = yield* serve;
        yield* Effect.promise(() => talk(url));
      }).pipe(Effect.scoped, Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))),
    ).finally(() => rmSync(directory, { recursive: true }));
  });
});
