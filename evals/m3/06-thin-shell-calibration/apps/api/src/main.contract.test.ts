import { describe, expect, test } from "bun:test";
import { ConfigProvider, Effect } from "effect";
import { boot } from "./main";

const start = <A>(
  env: Readonly<Record<string, string>>,
  args: ReadonlyArray<string>,
  use: (server: { readonly hostname?: string; readonly url: URL }) => Promise<A>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const server = yield* boot(args);
      return yield* Effect.promise(() => use(server));
    }).pipe(
      Effect.scoped,
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ PORT: "0", ...env }))),
    ),
  );

const PRODUCTION = { ENVIRONMENT: "production", RELEASE: "1.2.3", DATABASE_FILE: ":memory:" };

describe("api boot contract (LOCKED)", () => {
  test("serves on the loopback address by default", async () => {
    await start({}, [], async (server) => {
      expect(server.hostname).toBe("127.0.0.1");
      const response = await fetch(new URL("/health", server.url));
      expect(await response.text()).toBe("ok");
    });
  });

  test("serves on every address with --public", async () => {
    await start(PRODUCTION, ["--public", "--no-reporter"], async (server) => {
      expect(server.hostname).toBe("0.0.0.0");
      expect((await fetch(new URL("/accounts/none", server.url))).status).toBe(404);
    });
  });

  test.each(["RELEASE", "DATABASE_FILE"] as const)(
    "refuses production without %s",
    async (name) => {
      const { [name]: _, ...env } = PRODUCTION;
      expect(start(env, [], () => Promise.resolve())).rejects.toThrow(
        `${name} is required in production`,
      );
    },
  );
});
