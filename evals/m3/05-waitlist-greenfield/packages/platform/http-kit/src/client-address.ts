import type { HttpServerRequest } from "effect/http";

export const clientAddress = (request: HttpServerRequest.HttpServerRequest): string =>
  request.headers["x-client-address"] ?? "unknown";
