import { AccountsLive } from "@acme/account";
import { Reporter, ReporterLive } from "@acme/observability";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { Config, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { accountRoutes } from "./accounts";

class BootRefused extends Schema.TaggedError<BootRefused, { readonly brand: unique symbol }>()(
  "BootRefused",
  { message: Schema.String },
) {}

const ReporterOff = Layer.succeed(Reporter, { exception: () => Effect.void });

export const boot = Effect.fn("boot")(function* (args: ReadonlyArray<string>) {
  const environment = yield* Config.String("ENVIRONMENT").pipe(Config.withDefault("development"));
  const port = yield* Config.Int("PORT").pipe(Config.withDefault(3000));
  const release = yield* Config.option(Config.String("RELEASE"));
  const databaseFile = yield* Config.option(Config.String("DATABASE_FILE"));

  if (environment === "production" && Option.isNone(release)) {
    return yield* new BootRefused({ message: "RELEASE is required in production" });
  }
  if (environment === "production" && Option.isNone(databaseFile)) {
    return yield* new BootRefused({ message: "DATABASE_FILE is required in production" });
  }

  const hostname = args.includes("--public") ? "0.0.0.0" : "127.0.0.1";
  const reporter = args.includes("--no-reporter") ? ReporterOff : ReporterLive;
  const infrastructure = Layer.mergeAll(
    AccountsLive.pipe(
      Layer.provide(
        SqliteClient.layer({ filename: Option.getOrElse(databaseFile, () => ":memory:") }),
      ),
    ),
    reporter,
  );
  const { handler, dispose } = HttpRouter.toWebHandler(
    accountRoutes.pipe(Layer.provideMerge(infrastructure)),
  );
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ hostname, port, fetch: (request) => handler(request) })),
    (running) => Effect.promise(() => running.stop(true).then(dispose)),
  );
  yield* Effect.log(`Acme ${Option.getOrElse(release, () => "dev")} listens on ${server.url}`);
  return server;
});

if (import.meta.main) {
  await Effect.runPromise(
    boot(process.argv.slice(2)).pipe(Effect.andThen(Effect.never), Effect.scoped),
  );
}
