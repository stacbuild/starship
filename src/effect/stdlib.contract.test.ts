import { Array, Record } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { clearScopeCache, effectPlugin } from "./index.ts";
import type { AstNode } from "./plugin.ts";

const ROOT = "/repo";

type TestWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly kind: string;
  readonly wire?: boolean;
  readonly uiServerPaths?: ReadonlyArray<string>;
};

const WORKSPACES: ReadonlyArray<TestWorkspace> = [
  { name: "@example/orders", dir: "packages/orders", kind: "domain" },
  { name: "@example/model", dir: "packages/model", kind: "shared" },
  { name: "@example/contract", dir: "packages/contract", kind: "shared" },
  { name: "@example/stripe", dir: "packages/stripe", kind: "vendor" },
  { name: "@example/db", dir: "packages/db", kind: "platform" },
  { name: "@example/host", dir: "packages/host", kind: "platform" },
  { name: "@example/api", dir: "apps/api", kind: "service" },
  {
    name: "@example/web",
    dir: "apps/web",
    kind: "ui",
    uiServerPaths: ["src/server", "src/routes/**/api.ts"],
  },
  { name: "@example/tools", dir: "tooling/tools", kind: "tooling" },
];

const WITH_WIRE = Array.map(WORKSPACES, (workspace) =>
  workspace.name === "@example/contract" ? { ...workspace, wire: true } : workspace,
);

const PRODUCTION_DIRS = [
  "packages/orders",
  "packages/model",
  "packages/stripe",
  "packages/db",
  "apps/api",
];

const EXEMPT_DIRS = ["packages/host", "tooling/tools"];

const TEST_FILES = [
  "src/a.oracle.test.ts",
  "src/a.contract.test.ts",
  "src/a.e2e.test.ts",
  "src/a.testkit.ts",
];

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  const fields: Readonly<Record<string, unknown>> = node;
  for (const value of Record.values(fields)) {
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value];
    for (const child of Array.filter(items, isNode)) {
      walk(child, visit);
    }
  }
}

function lint(
  rule: string,
  file: string,
  source: string,
  workspaces: ReadonlyArray<TestWorkspace> = WORKSPACES,
): ReadonlyArray<string> {
  const parsed = parseSync(file, source, { preserveParens: false });
  expect(parsed.errors, source).toEqual([]);
  const program: unknown = parsed.program;
  const messages: Array<string> = [];
  const listeners =
    effectPlugin.rules[rule]?.create({
      filename: join(ROOT, file),
      options: [{ root: ROOT, workspaces, hosts: ["@example/host"] }],
      report: ({ message }) => {
        messages.push(message);
      },
    }) ?? {};
  if (isNode(program)) {
    walk(program, (node) => listeners[node.type]?.(node));
  }
  return messages;
}

function miscounted(
  rule: string,
  file: string,
  count: number,
  sources: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return Array.filter(sources, (source) => lint(rule, file, source).length !== count);
}

const taggedStatus = (schema: string): string =>
  `class Missing extends ${schema}.TaggedError<Missing>()("Missing", {}, { httpApiStatus: 404 }) {}`;

const plainStatus = (schema: string): string =>
  `class Fault extends ${schema}.Error<Fault>("Fault")({}, { httpApiStatus: 503 }) {}`;

const invalidError = (constructor: string, status: string, body = ""): string =>
  `class Invalid extends ${constructor}<Invalid>("Invalid")({ message: text }, { httpApiStatus: ${status} }) {${body}}`;

const ambientFix = (source: string): string =>
  Array.join(lint("no-ambient-time-or-random", "packages/orders/src/a.ts", source), "\n");

const uiFetches = (file: string, source: string): number =>
  lint("no-raw-fetch", `apps/web/${file}`, source).length;

afterEach(() => {
  clearScopeCache();
});

describe("no-raw-crypto", () => {
  const FILE = "apps/api/src/sign.ts";

  test("refuses every value load of node:crypto and passes type-only ones", () => {
    expect(
      miscounted("no-raw-crypto", FILE, 1, [
        'import { createHash } from "node:crypto";',
        'import * as nodeCrypto from "crypto";',
        'import crypto from "node:crypto";',
        'import "node:crypto";',
        'import { type KeyObject, createHmac } from "node:crypto";',
        'export { createHash } from "node:crypto";',
        'export * from "node:crypto";',
        'import crypto = require("node:crypto");',
        'const crypto = require("node:crypto");',
        'const { createHash } = require("node:crypto");',
        'const { createHash } = await import("node:crypto");',
        'const load = () => import("crypto");',
      ]),
    ).toEqual([]);
    expect(
      miscounted("no-raw-crypto", FILE, 0, [
        'import type { KeyObject } from "node:crypto";',
        'import { type KeyObject } from "node:crypto";',
        'export type { KeyObject } from "node:crypto";',
        'type Key = import("node:crypto").KeyObject;',
        'import { createHash } from "./crypto.ts";',
        'import { Digest } from "effect/crypto";',
      ]),
    ).toEqual([]);
  });

  test("refuses crypto.subtle however it is reached and respects local bindings", () => {
    expect(
      miscounted("no-raw-crypto", FILE, 1, [
        'crypto.subtle.digest("SHA-256", bytes);',
        'crypto?.subtle?.digest("SHA-256", bytes);',
        "globalThis.crypto.subtle.sign(a, b, c);",
        "window.crypto.subtle;",
        "self.crypto.subtle;",
        'globalThis["crypto"]["subtle"];',
        "(crypto as Crypto).subtle;",
        "const { subtle } = crypto;",
        "const { subtle: s } = globalThis.crypto;",
        "const { crypto: { subtle } } = globalThis;",
        "const web = globalThis.crypto; web.subtle.verify(a, b, c, d);",
        "const { crypto: web } = globalThis; web.subtle;",
        "const f = ({ subtle } = crypto) => subtle;",
        "declare const crypto: Crypto; crypto.subtle;",
      ]),
    ).toEqual([]);
    expect(
      miscounted("no-raw-crypto", FILE, 0, [
        "const sign = (crypto: Vault) => crypto.subtle.sign();",
        "const crypto = makeVault(); crypto.subtle;",
        "function f() { crypto.subtle; var crypto = vault; }",
        'import { crypto } from "./vault.ts"; crypto.subtle;',
        "vault.crypto.subtle;",
        "const { subtle } = vault;",
        "type Subtle = typeof crypto.subtle;",
        "crypto.randomUUID();",
      ]),
    ).toEqual([]);
  });

  test("covers every production package but tooling and hosts, and spares tests and testkits", () => {
    const source = 'import { createHash } from "node:crypto"; crypto.subtle;';
    for (const dir of [...PRODUCTION_DIRS, "apps/web"]) {
      expect(lint("no-raw-crypto", `${dir}/src/a.ts`, source), dir).toHaveLength(2);
    }
    for (const dir of EXEMPT_DIRS) {
      expect(lint("no-raw-crypto", `${dir}/src/a.ts`, source), dir).toEqual([]);
    }
    for (const file of TEST_FILES) {
      expect(lint("no-raw-crypto", `packages/orders/${file}`, source), file).toEqual([]);
    }
    const [used, loaded] = lint("no-raw-crypto", FILE, source);
    expect(loaded).toContain('@example/api (service) must not load "node:crypto".');
    expect(used).toContain("must not use `crypto.subtle`.");
    expect(used).toContain("Digest, Mac, Aead, Cipher, Kdf, Password, Signature, KeyWrap");
    expect(used).toContain("(run `starship explain starship-effect/no-raw-crypto`)");
  });
});

describe("no-raw-fetch", () => {
  const FILE = "apps/api/src/client.ts";

  test("refuses the global fetch however it is reached", () => {
    expect(
      miscounted("no-raw-fetch", FILE, 1, [
        "fetch(url);",
        "globalThis.fetch(url);",
        "window.fetch(url);",
        "self.fetch(url);",
        "global.fetch(url);",
        "const { fetch } = globalThis; fetch(url);",
        "const { fetch: send } = window; send(url);",
        "const g = globalThis; g.fetch(url);",
        "const send = fetch;",
        "const local = (send = fetch) => send(url);",
        "export default { fetch };",
        "const read = () => { { const fetch = 1; } return fetch(url); };",
      ]),
    ).toEqual([]);
  });

  test("passes shadowed bindings, methods, properties, and types named fetch", () => {
    expect(
      miscounted("no-raw-fetch", FILE, 0, [
        "const fetchThrough = (fetch: ApiFetch) => { const send = (input: Request) => fetch(input); return send; };",
        "const fetch = (request: Request) => handler.fetch(request); export default worker({ fetch });",
        "function f() { return fetch(url); function fetch(u: string) { return u; } }",
        'import { fetch } from "./http.ts"; fetch(url);',
        "const { fetch } = binding; fetch(url);",
        "const f = ({ fetch }: Env) => fetch(url);",
        "for (const fetch of clients) fetch(url);",
        "try { run(); } catch (fetch) { fetch(url); }",
        "worker.fetch(request); handler.fetch(request); env.API.fetch(request);",
        "class Entry extends WorkerEntrypoint { override async fetch(request: Request) { return handle(request); } }",
        "class Client { constructor(private readonly fetch: Send) { fetch(url); } }",
        "export default { fetch: (request: Request) => handler(request) };",
        "type Send = typeof fetch; const send = make() as typeof fetch;",
        'self.addEventListener("fetch", handle);',
      ]),
    ).toEqual([]);
  });

  test("covers ui server files always and ui browser files only when they import effect values", () => {
    const effect = 'import { Effect } from "effect"; Effect.tryPromise(() => fetch(url));';
    const http = 'import { HttpClient } from "effect/http"; fetch(url);';
    const plain =
      'self.addEventListener("fetch", (event) => event.respondWith(fetch(event.request)));';
    const typed = 'import type { Effect } from "effect"; fetch(url);';
    for (const file of ["src/server/api.ts", "src/server/nested/x.ts", "src/routes/a/b/api.ts"]) {
      expect(uiFetches(file, plain), file).toBe(1);
      expect(uiFetches(file, effect), file).toBe(1);
    }
    for (const file of ["src/sw.ts", "src/server-data.ts", "src/routes/a/page.ts"]) {
      expect(uiFetches(file, plain), file).toBe(0);
      expect(uiFetches(file, typed), file).toBe(0);
      expect(uiFetches(file, effect), file).toBe(1);
      expect(uiFetches(file, http), file).toBe(1);
    }
  });

  test("covers every other production package but tooling and hosts, and spares tests and testkits", () => {
    for (const dir of PRODUCTION_DIRS) {
      expect(lint("no-raw-fetch", `${dir}/src/a.ts`, "fetch(url);"), dir).toHaveLength(1);
    }
    for (const dir of EXEMPT_DIRS) {
      expect(lint("no-raw-fetch", `${dir}/src/a.ts`, "fetch(url);"), dir).toEqual([]);
    }
    for (const file of TEST_FILES) {
      expect(lint("no-raw-fetch", `apps/api/${file}`, "fetch(url);"), file).toEqual([]);
    }
    const [message] = lint("no-raw-fetch", FILE, "globalThis.fetch(url);");
    expect(message).toContain(
      "@example/api (service) must not use the global `globalThis.fetch`. [care] Call HttpClient.HttpClient from effect/http, and provide FetchHttpClient.layer at the composition root.",
    );
  });
});

describe("prefer-effect-stdlib", () => {
  test("names the Effect 4 replacement of every banned package, by name and subpath", () => {
    const replacements: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
      ['`Schema` from "effect"', ["zod", "valibot", "yup", "arktype", "@sinclair/typebox"]],
      ['`HttpClient` from "effect/http"', ["axios", "ky", "got", "node-fetch", "undici", "ofetch"]],
      ['`Effect.log*` and `Logger` from "effect"', ["pino", "winston", "consola", "bunyan"]],
      ['`DateTime` and `Duration` from "effect"', ["dayjs", "date-fns", "moment", "luxon"]],
      [
        '`SecureRandom` from "effect/crypto"',
        ["uuid", "nanoid", "ulid", "cuid", "@paralleldrive/cuid2"],
      ],
      ['`Schedule` and `Effect.retry` from "effect"', ["p-retry", "async-retry"]],
      ['`Semaphore` (`Semaphore.make`) and `Queue` from "effect"', ["p-limit", "p-queue"]],
      ['`Cache` from "effect"', ["lru-cache"]],
      ['`Password` and `Kdf` from "effect/crypto"', ["bcryptjs", "bcrypt"]],
      ['`Command`, `Flag`, and `Argument` from "effect/cli"', ["commander", "yargs", "cac"]],
    ];
    for (const [use, packages] of replacements) {
      for (const source of Array.flatMap(packages, (name) => [name, `${name}/sub/path`])) {
        const messages = lint(
          "prefer-effect-stdlib",
          "packages/orders/src/a.ts",
          `import x from "${source}";`,
        );
        expect(messages, source).toHaveLength(1);
        expect(messages[0]).toContain(
          `@example/orders (domain) must not load "${source}"; use ${use}`,
        );
      }
    }
  });

  test("covers re-exports, dynamic imports, and require, and passes types and other packages", () => {
    const file = "apps/web/src/form.ts";
    expect(
      miscounted("prefer-effect-stdlib", file, 1, [
        'export { z } from "zod";',
        'export * from "zod/v4";',
        'const { z } = await import("zod");',
        'const zod = await import("zod");',
        'const zod = require("zod");',
        'import { type ZodType, z } from "zod";',
      ]),
    ).toEqual([]);
    expect(
      miscounted("prefer-effect-stdlib", file, 0, [
        'import type { ZodType } from "zod";',
        'export type { ZodType } from "zod";',
        'export type * from "zod";',
        'import { chunk } from "lodash";',
        'import { x } from "zod-to-json-schema";',
        'import { x } from "@sinclair/other";',
        'import { x } from "@acme/zod";',
        'import { x } from "./zod";',
        'load("zod");',
      ]),
    ).toEqual([]);
  });

  test("spares tooling, hosts, tests, and testkits", () => {
    const source = 'import { z } from "zod";';
    for (const dir of EXEMPT_DIRS) {
      expect(lint("prefer-effect-stdlib", `${dir}/src/a.ts`, source), dir).toEqual([]);
    }
    for (const file of TEST_FILES) {
      expect(lint("prefer-effect-stdlib", `apps/api/${file}`, source), file).toEqual([]);
    }
  });
});

describe("no-http-api-below-shell", () => {
  const RULE = "no-http-api-below-shell";
  const FILE = "packages/orders/src/api.ts";
  const DECLARATION = 'import { HttpApi } from "effect/http-api";';

  test("refuses HTTP API declarations however they load, and passes types and the client", () => {
    expect(
      miscounted(RULE, FILE, 1, [
        ...Array.map(
          [
            "HttpApi",
            "HttpApiGroup",
            "HttpApiEndpoint",
            "HttpApiError",
            "HttpApiSchema",
            "HttpApiBuilder",
            "HttpApiMiddleware",
            "HttpApiSecurity",
            "HttpApiSwagger",
            "HttpApiScalar",
          ],
          (name) => `import { ${name} } from "effect/http-api";`,
        ),
        'import { HttpApi as Api } from "effect/unstable/httpapi";',
        'import { HttpApi, FileSystem } from "@effect/platform";',
        'import * as HttpApiGroup from "effect/http-api/HttpApiGroup";',
        'import { make } from "@effect/platform/HttpApi";',
        'import * as Http from "effect/http-api"; Http.HttpApiGroup.make("orders");',
        'export { HttpApiError } from "effect/http-api";',
        'export * from "effect/http-api";',
        'const { HttpApi } = await import("effect/http-api");',
        'const api = await import("effect/http-api");',
        'require("effect/http-api/HttpApi");',
      ]),
    ).toEqual([]);
    expect(
      miscounted(RULE, FILE, 0, [
        'import type { HttpApi } from "effect/http-api";',
        'import { type HttpApi, HttpApiClient } from "effect/http-api";',
        'export type { HttpApi } from "effect/http-api";',
        'import * as Http from "effect/http-api"; Http.HttpApiClient.make(Api);',
        'const { HttpApiClient } = await import("effect/http-api");',
        'import * as Platform from "@effect/platform"; Platform.FileSystem;',
        'import { HttpApi } from "./http-api.ts";',
        'import { HttpClient } from "effect/http";',
      ]),
    ).toEqual([]);
  });

  test("refuses httpApiStatus on Schema.TaggedError and Schema.Error annotations", () => {
    expect(
      miscounted(RULE, FILE, 1, [
        `import { Schema } from "effect"; ${taggedStatus("Schema")}`,
        `import { Schema as S } from "effect"; ${taggedStatus("S")}`,
        `import * as S from "effect/Schema"; ${plainStatus("S")}`,
        `import { Schema } from "effect"; export const Fault = ${plainStatus("Schema")};`,
        'import { Error as SchemaError } from "effect/Schema"; class F extends SchemaError<F>("F")({}, { httpApiStatus: 400 }) {}',
      ]),
    ).toEqual([]);
    expect(
      miscounted(RULE, FILE, 0, [
        'import { Schema } from "effect"; class F extends Schema.Error<F>("F")({ httpApiStatus: Schema.Number }) {}',
        'import { Schema } from "effect"; class F extends Schema.TaggedError<F>()("F", {}) {}',
        `import { Schema } from "./schema.ts"; ${taggedStatus("Schema")}`,
      ]),
    ).toEqual([]);
  });

  test("covers shared packages without wire: true only once a workspace declares it", () => {
    const reported = (workspaces: ReadonlyArray<TestWorkspace>): ReadonlyArray<string> =>
      Array.flatMap(workspaces, ({ dir, name }) =>
        lint(RULE, `${dir}/src/a.ts`, DECLARATION, workspaces).length === 0 ? [] : [name],
      );
    expect(reported(WORKSPACES)).toEqual(["@example/orders", "@example/stripe", "@example/db"]);
    expect(reported(WITH_WIRE)).toEqual([
      "@example/orders",
      "@example/model",
      "@example/stripe",
      "@example/db",
    ]);
    for (const file of TEST_FILES) {
      expect(lint(RULE, `packages/orders/${file}`, DECLARATION, WITH_WIRE), file).toEqual([]);
    }
    const [message] = lint(RULE, FILE, DECLARATION);
    expect(message).toContain(
      '@example/orders (domain) must not load the HTTP API declaration `HttpApi` from "effect/http-api".',
    );
  });
});

describe("Schema.Error and Schema aliases", () => {
  const ERRORS = "http-api-error-reporter-ignore";
  const TAGS = "no-manual-effect-error-tag";
  const FILE = "packages/contract/src/errors.ts";

  test("http-api-error-reporter-ignore reads the second argument of Schema.Error through every import", () => {
    const imports: ReadonlyArray<readonly [string, string]> = [
      ['import { ErrorReporter, Schema } from "effect";', "Schema.Error"],
      ['import { ErrorReporter, Schema as S } from "effect";', "S.Error"],
      [
        'import * as S from "effect/Schema"; import * as ErrorReporter from "effect/ErrorReporter";',
        "S.Error",
      ],
      [
        'import { Error as SchemaError } from "effect/Schema"; import { ErrorReporter } from "effect";',
        "SchemaError",
      ],
    ];
    for (const [header, constructor] of imports) {
      expect(
        miscounted(ERRORS, FILE, 1, [
          `${header} ${invalidError(constructor, "400")}`,
          `${header} ${invalidError(constructor, "Status.Invalid")}`,
        ]),
      ).toEqual([]);
      expect(
        miscounted(ERRORS, FILE, 0, [
          `${header} ${invalidError(constructor, "503")}`,
          `${header} ${invalidError(constructor, "400", "override readonly [ErrorReporter.ignore] = true;")}`,
        ]),
      ).toEqual([]);
    }
    expect(
      miscounted(ERRORS, FILE, 1, [
        'import { TaggedError as Tagged } from "effect/Schema"; class A extends Tagged<A>()("A", {}, { httpApiStatus: 404 }) {}',
      ]),
    ).toEqual([]);
  });

  test("no-manual-effect-error-tag points a Schema.Error with a _tag to Schema.TaggedError", () => {
    const sources = [
      'class A extends Schema.Error<A>("A")({ _tag: Schema.tag("A") }) {}',
      'import { Schema as S } from "effect"; class A extends S.Error<A>("A")({ _tag: S.tag("A") }, { httpApiStatus: 400 }) {}',
      'import * as S from "effect/Schema"; class A extends S.Error<A>("A")({}) { readonly _tag = "A"; }',
      'import { Error as SchemaError } from "effect/Schema"; class A extends SchemaError<A>("A")({ _tag: tag }) {}',
    ];
    for (const source of sources) {
      const messages = lint(TAGS, FILE, source);
      expect(messages, source).toHaveLength(1);
      expect(messages[0]).toContain("[safe] Extend Schema.TaggedError instead");
    }
    expect(
      miscounted(TAGS, FILE, 0, [
        'class A extends Schema.Error<A>("A")({ id: Schema.String }) {}',
        'class A extends Schema.TaggedError<A>()("A", {}) {}',
        'class A extends Other.Error<A>("A")({ _tag: tag }) {}',
      ]),
    ).toEqual([]);
  });

  test("no-manual-effect-error-tag follows aliases of Schema and Data", () => {
    expect(
      miscounted(TAGS, FILE, 1, [
        'class A extends Schema.TaggedError<A>()("A", { _tag: tag }) {}',
        'import { Schema as S } from "effect"; class A extends S.TaggedError<A>()("A", { _tag: tag }) {}',
        'import { TaggedError } from "effect/Schema"; class A extends TaggedError<A>()("A", { _tag: tag }) {}',
        'class A extends Data.TaggedError("A")<{}> { readonly _tag = "A"; }',
        'import { Data as D } from "effect"; class A extends D.TaggedError("A")<{}> { readonly _tag = "A"; }',
        'import * as D from "effect/Data"; class A extends D.TaggedError("A")<{}> { readonly _tag = "A"; }',
        'import { TaggedError } from "effect/Data"; class A extends TaggedError("A")<{}> { readonly _tag = "A"; }',
        'class A extends Error { readonly _tag = "A"; }',
      ]),
    ).toEqual([]);
  });
});

describe("no-ambient-time-or-random fixes", () => {
  test("steers cryptographic randomness to SecureRandom and only Math.random to Random", () => {
    for (const source of [
      "crypto.randomUUID();",
      "crypto.getRandomValues(bytes);",
      "crypto.subtle.generateKey(a, b, c);",
      'import { randomBytes } from "node:crypto";',
      'import * as nc from "node:crypto"; nc.randomInt(3);',
    ]) {
      const message = ambientFix(source);
      expect(message, source).toContain("[safe] Take SecureRandom from effect/crypto");
      expect(message).toContain("SecureRandom.layerWebCrypto");
      expect(message).toContain("Random from effect is not cryptographically secure");
      expect(message).toEndWith(
        "(run `starship explain starship-effect/no-ambient-time-or-random`)",
      );
    }
    expect(ambientFix("Math.random();")).toContain("[safe] Draw the non-cryptographic randomness");
    expect(ambientFix("Math.random();")).not.toContain("SecureRandom");
    expect(ambientFix("Date.now();")).toContain("[safe] Read time from Clock or DateTime.now.");
    expect(ambientFix('Date.parse("2026-01-01");')).toContain(
      "[safe] Parse dates with DateTime.make",
    );
  });
});
