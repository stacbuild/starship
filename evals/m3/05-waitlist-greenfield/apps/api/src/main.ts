import { ReporterLive } from "@acme/observability";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpRouter } from "effect/http";
import { waitlistRoutes } from "./waitlist";

const infrastructure = Layer.mergeAll(
  SqliteClient.layer({ filename: "waitlist.sqlite" }),
  SecureRandom.layerWebCrypto,
  ReporterLive,
);

const { handler } = HttpRouter.toWebHandler(
  waitlistRoutes.pipe(Layer.provideMerge(infrastructure)),
);

Bun.serve({ fetch: (request) => handler(request) });
