import { Array, Order, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { E2eCoverageConfig, StarshipConfigInput } from "../core/index.ts";
import { compilePolicy, Starship } from "../core/index.ts";
import { discoverWorkspaces, listRepoFiles } from "../dag/index.ts";
import { apiTargets } from "./e2e-targets.ts";
import { collectUsage } from "./e2e-usage.ts";
import { checkE2e } from "./e2e.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

const WORKSPACES: StarshipConfigInput["workspaces"] = {
  packages: {
    "@x/e2e": { kind: "tooling" },
    "@x/wire": { kind: "shared" },
    "@x/web": { kind: "service" },
  },
};

const ITEMS = lines(
  'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
  'export class Items extends HttpApiGroup.make("items")',
  '  .add(HttpApiEndpoint.get("get", "/api/items/:id"))',
  '  .add(HttpApiEndpoint.patch("rename", "/api/items/:id"))',
  '  .add(HttpApiEndpoint.delete("remove", "/api/items/:id"))',
  '  .add(HttpApiEndpoint.put("part", "/api/uploads/:id/part/:part")) {}',
);

const POSTS_ROUTE = lines(
  'import { createFileRoute } from "@tanstack/react-router";',
  'export const Route = createFileRoute("/posts/$postId")({});',
);

function uncovered(
  e2eFiles: Readonly<Record<string, string>>,
  coverage: E2eCoverageConfig = { api: { package: "@x/wire" } },
): ReadonlyArray<string> {
  const root = mkdtempSync(join(tmpdir(), "starship-cli-e2e-requests-"));
  dirs.push(root);
  const files = {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
    ),
    "packages/wire/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/wire" }),
    ),
    "packages/wire/src/items.ts": ITEMS,
    "packages/web/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/web" }),
    ),
    "packages/web/src/routes/posts.$postId.tsx": POSTS_ROUTE,
    "packages/e2e/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/e2e" }),
    ),
    ...Record.fromEntries(
      Array.map(Record.toEntries(e2eFiles), ([file, source]) => [`packages/e2e/${file}`, source]),
    ),
  };
  for (const [name, content] of Record.toEntries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const policy = compilePolicy(
    Starship.define({ workspaces: WORKSPACES, packs: [Starship.core()] }),
    Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir })),
  );
  return Array.map(
    checkE2e(root, { pack: "e2e", workspaces: ["@x/e2e"], coverage }, policy, listRepoFiles(root))
      .findings,
    ({ rule, detail }) => `${rule} ${String.split(detail, " has no ")[0] ?? ""}`,
  );
}

const requests = (...source: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.map(
    collectUsage([{ file: "a.e2e.test.ts", source: lines(...source) }]).requests,
    ({ method, path }) => `${method ?? "?"} ${String.replaceAll("\u0000", "*")(path)}`,
  );

const importing = (specifier: string): string =>
  lines(`import { loft } from "${specifier}";`, "await loft.start();");

const GET_ITEM = "starship/e2e-uncovered items.get (GET /api/items/:id)";
const RENAME = "starship/e2e-uncovered items.rename (PATCH /api/items/:id)";
const REMOVE = "starship/e2e-uncovered items.remove (DELETE /api/items/:id)";
const PART = "starship/e2e-uncovered items.part (PUT /api/uploads/:id/part/:part)";

describe("E2E API coverage by HTTP method", () => {
  test("records the method of every HttpApiEndpoint constructor, and none for a make call that computes it", () => {
    const source = lines(
      'import { HttpApiEndpoint as E } from "effect/http-api";',
      'const PUT = "PUT";',
      ...Array.map(
        ["get", "query", "post", "put", "patch", "delete", "del", "head", "options"],
        (name) => `export const ${name}_ = E.${name}("${name}", "/x");`,
      ),
      'export const made = E.make("PATCH")("made", "/x");',
      'export const named = E.make(PUT)("named", "/x");',
      'export const computed = E.make(verb())("computed", "/x");',
    );
    expect(
      Array.map(apiTargets([{ file: "api.ts", source }]), ({ id, method }) => [id, method]),
    ).toEqual([
      ["get", "GET"],
      ["query", "QUERY"],
      ["post", "POST"],
      ["put", "PUT"],
      ["patch", "PATCH"],
      ["delete", "DELETE"],
      ["del", "DELETE"],
      ["head", "HEAD"],
      ["options", "OPTIONS"],
      ["made", "PATCH"],
      ["named", "PUT"],
      ["computed", undefined],
    ]);
  });

  test("a request covers only the endpoint with its method on a shared path", () => {
    expect(uncovered({ "a.e2e.test.ts": 'await fetch("/api/items/1");\n' })).toEqual([
      RENAME,
      REMOVE,
      PART,
    ]);
    expect(
      uncovered({ "a.e2e.test.ts": 'await fetch("/api/items/1", { method: "PATCH" });\n' }),
    ).toEqual([GET_ITEM, REMOVE, PART]);
  });

  test("a typed client call covers its own endpoint and no other on the path", () => {
    expect(uncovered({ "a.e2e.test.ts": "await client.items.rename({ id });\n" })).toEqual([
      GET_ITEM,
      REMOVE,
      PART,
    ]);
  });

  test("an exemption stays valid while tests cover another method on its path, and goes stale once they cover its own", () => {
    const coverage: E2eCoverageConfig = {
      api: { package: "@x/wire" },
      exempt: [{ target: "items.remove", why: "Deletes the shared fixture." }],
    };
    expect(
      uncovered({ "a.e2e.test.ts": 'await request.get("/api/items/1");\n' }, coverage),
    ).toEqual([RENAME, PART]);
    expect(
      uncovered({ "a.e2e.test.ts": 'await request.delete("/api/items/1");\n' }, coverage),
    ).toEqual([
      GET_ITEM,
      RENAME,
      PART,
      "starship/e2e-stale-exempt Starship.e2e coverage.exempt lists items.remove, which an E2E test now covers.",
    ]);
  });

  test("ignores strings that no request uses", () => {
    expect(
      requests(
        'const unused = "/api/items/1";',
        'test("/api/items/1", () => {});',
        'expect(link).toBe("/api/items/1");',
        'expect(link.startsWith("/api/items/")).toBe(true);',
        "logger.info(`/api/items/${id}`);",
        'const card = { title: "/api/items/1" };',
      ),
    ).toEqual([]);
  });

  test("reads the method from the call name, an argument, or the options, and defaults to GET", () => {
    const cases = {
      'fetch("/a");': ["GET /a"],
      'fetch("/a", { headers });': ["GET /a"],
      'fetch("/a", { method: "post", body });': ["POST /a"],
      'fetch(new URL("/a", base), { method: "PUT" });': ["PUT /a"],
      'fetch(new Request("/a", { method: "DELETE" }));': ["DELETE /a"],
      'const init = { method: "PUT" }; fetch("/a", { ...init, body });': ["PUT /a"],
      'request.post("/a", { json });': ["POST /a"],
      'api.del("/a");': ["DELETE /a"],
      'HttpClientRequest.make("PATCH")("/a");': ["PATCH /a"],
      'app.request("/a", { method: "QUERY" });': ["QUERY /a"],
      'axios({ url: "/a", method: "PUT" });': ["PUT /a"],
      'server.inject({ method: "POST", url: "/a" });': ["POST /a"],
      'loft.answered("DELETE", `/a/${id}`);': ["DELETE /a/*"],
      'page.goto("/a");': ["GET /a"],
      'page.waitForResponse((r) => r.url().endsWith("/a") && r.request().method() === "POST");': [
        "POST /a",
      ],
      'fetch("/a", init);': ["? /a"],
      'fetch("/a", { method: verb });': ["? /a"],
      'page.route("**/a", handler);': ["? **/a"],
    };
    for (const [source, expected] of Record.toEntries(cases)) {
      expect({ source, found: requests(source) }).toEqual({ source, found: expected });
    }
  });

  test("a request of unknown method covers an endpoint only when no other method shares its path", () => {
    expect(
      uncovered({
        "a.e2e.test.ts": lines(
          'await page.route("**/api/uploads/*/part/*", hold);',
          'await page.route("**/api/items/*", hold);',
        ),
      }),
    ).toEqual([GET_ITEM, RENAME, REMOVE]);
  });

  test("follows constants, lists, loops, and path builders to the request that uses them", () => {
    expect(
      requests(
        'const BASE = "/api";',
        "const paths = { list: `${BASE}/list`, item: (id: string) => `/api/items/${id}` };",
        "await request.get(paths.list);",
        "await request.patch(paths.item(id));",
        'for (const path of ["/b", "/c"]) { await fetch(path); }',
        "await Promise.all([`/d/${id}`].map((path) => request.delete(guest(path))));",
        'await fetch(draft ? "/e" : "/f");',
      ),
    ).toEqual([
      "GET /api/list",
      "PATCH /api/items/*",
      "GET /b",
      "GET /c",
      "DELETE /d/*",
      "GET /e",
      "GET /f",
    ]);
  });

  test("resolves a name in the nearest scope, so a shadowed constant is not requested", () => {
    expect(
      requests(
        'const path = "/outer";',
        'test("a", async () => { const path = "/inner"; await fetch(path); });',
        "const send = async (path: string) => { await fetch(path); };",
      ),
    ).toEqual(["GET /inner"]);
    expect(requests("const path = `/a/${path}`;", "await fetch(path);")).toHaveLength(1);
  });

  test("gives a call of a local helper the method the helper sends", () => {
    expect(
      Array.sort(
        requests(
          'const put = (path: string, body: Blob) => fetch(base + path, { method: "PUT", body });',
          "const api = (path: string, init?: RequestInit) => fetch(`${base}${path}`, init);",
          'const remove = (path: string) => api(path, { method: "DELETE" });',
          "function send(path: string, method = 'POST') { return fetch(path, { method }); }",
          "const traced = Effect.fn('traced')(function* (path: string) { yield* http.head(path); });",
          'await put("/a", body);',
          'await api("/b");',
          'await api("/c", { method: "PATCH" });',
          'await remove("/d");',
          'await send("/e");',
          'await send("/f", "PUT");',
          'await traced("/g");',
        ),
        Order.String,
      ),
    ).toEqual(["DELETE /d", "GET /b", "HEAD /g", "PATCH /c", "POST /e", "PUT /a", "PUT /f"]);
  });
});

describe("E2E paths and helper modules", () => {
  test("matches a path joined with + like a template literal, and never by its static prefix alone", () => {
    expect(
      requests(
        'await request.get(base + "/api/items/" + id);',
        'await request.get(origin + port + "/api/uploads/" + (id + 1) + "/part");',
      ),
    ).toEqual(["GET */api/items/*", "GET **/api/uploads/**/part"]);
    expect(
      uncovered({ "a.e2e.test.ts": 'await request.get(base + "/api/items/" + id);\n' }),
    ).toEqual([RENAME, REMOVE, PART]);
    const routes: E2eCoverageConfig = { routes: { package: "@x/web" } };
    expect(uncovered({ "a.e2e.test.ts": 'await open(base + "/posts/" + id);\n' }, routes)).toEqual(
      [],
    );
    expect(
      uncovered({ "a.e2e.test.ts": 'await open(base + "/posts/" + id + "/edit");\n' }, routes),
    ).toEqual(["starship/e2e-uncovered route /posts/$postId"]);
  });

  test("counts requests of modules an E2E file imports, directly or through a re-export or a tsconfig path", () => {
    const helper = 'export const loft = { start: () => request.get("/api/items/1") };\n';
    const covered = [RENAME, REMOVE, PART];
    expect(
      uncovered({ "tests/a.e2e.test.ts": importing("../src/loft"), "src/loft.ts": helper }),
    ).toEqual(covered);
    expect(
      uncovered({
        "tests/a.e2e.test.ts": importing("../src/index.ts"),
        "src/index.ts": 'export * from "./loft.tsx";\n',
        "src/loft.tsx": helper,
      }),
    ).toEqual(covered);
    expect(
      uncovered({
        "tests/a.e2e.test.ts": importing("~/loft"),
        "tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            compilerOptions: { paths: { "~/*": ["./src/*"] } },
          }),
        ),
        "src/loft.ts": helper,
      }),
    ).toEqual(covered);
  });

  test("resolves a helper and a path constant across the modules it scans", () => {
    expect(
      uncovered({
        "tests/a.e2e.test.ts": lines(
          'import { putBytes } from "../src/client.ts";',
          'import { ITEM } from "../src/paths.ts";',
          "await putBytes(`/api/uploads/${id}/part/1`, bytes);",
          "await request.patch(ITEM);",
        ),
        "src/client.ts":
          'export const putBytes = (path: string, body: Blob) => fetch(base + path, { method: "PUT", body });\n',
        "src/paths.ts": 'export const ITEM = "/api/items/1";\n',
      }),
    ).toEqual([GET_ITEM, REMOVE]);
  });

  test("leaves out a module no E2E file imports, and a config file", () => {
    const source = 'export const item = () => fetch("/api/items/1");\n';
    expect(
      uncovered({
        "tests/a.e2e.test.ts": 'import config from "../e2e.config.ts";\nconfig.start();\n',
        "e2e.config.ts": source,
        "src/run.ts": source,
      }),
    ).toEqual([GET_ITEM, RENAME, REMOVE, PART]);
  });
});
