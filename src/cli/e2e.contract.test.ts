import { Array, Record, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { E2eDisabledPack, E2eEnabledPack, StarshipConfigInput } from "../core/index.ts";
import { compilePolicy, Starship } from "../core/index.ts";
import { discoverWorkspaces, listRepoFiles } from "../dag/index.ts";
import { apiTargets, unionTargets } from "./e2e-targets.ts";
import { checkE2e, e2eSection } from "./e2e.ts";
import { enabledCheckSteps, runCli } from "./index.ts";
import { syncStarshipSkills } from "./skills.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

function scratchRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-cli-e2e-"));
  dirs.push(dir);
  for (const [name, content] of Record.toEntries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const manifest = (name: string, scripts: Readonly<Record<string, string>> = {}): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name, scripts }),
  );

const WORKSPACES: StarshipConfigInput["workspaces"] = {
  packages: {
    "@x/e2e": { kind: "tooling" },
    "@x/wire": { kind: "shared" },
    "@x/web": { kind: "service" },
  },
};

const BASE_FILES = {
  "package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    }),
  ),
  "packages/wire/package.json": manifest("@x/wire"),
  "packages/web/package.json": manifest("@x/web"),
};

const ADMIN_GROUP = lines(
  'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
  'const USERS = "/admin/users";',
  'export class AdminGroup extends HttpApiGroup.make("admin")',
  '  .add(HttpApiEndpoint.get("listUsers", USERS))',
  '  .add(HttpApiEndpoint.get("getUser", "/admin/users/:id"))',
  '  .add(HttpApiEndpoint.delete("endSessions", "/admin/users/:id/sessions"))',
  '  .add(HttpApiEndpoint.make("POST")("invite", "/admin/invites")) {}',
);

const PULSES_GROUP = lines(
  'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
  'export class PulsesGroup extends HttpApiGroup.make("pulses")',
  '  .add(HttpApiEndpoint.post("create", "/pulses")) {}',
);

const JOBS = lines(
  'import { Schema } from "effect";',
  'export const PULSE_CREATED = "pulse/created";',
  'const Run = Schema.TaggedStruct("run", {});',
  "export const Job = Schema.Union([",
  "  Schema.TaggedStruct(PULSE_CREATED, { id: Schema.String }),",
  '  Schema.TaggedStruct("heartbeat", { at: Schema.Finite }),',
  "  Run,",
  "]);",
  'export const Other = Schema.TaggedStruct("other", {});',
);

const route = (path: string): string =>
  lines(
    'import { createFileRoute } from "@tanstack/react-router";',
    `export const Route = createFileRoute(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(path))})({});`,
  );

const E2E_TEST = lines(
  'import { expect, test } from "bun:test";',
  'import { client, page } from "./session.testkit.ts";',
  'test("admin lists users", async () => {',
  "  expect(await client.admin.listUsers()).toBeDefined();",
  "  const id = 42;",
  "  await fetch(`${process.env.BASE_URL}/admin/users/${id}?full=1`);",
  '  await page.goto("http://localhost:3000/");',
  '  await page.goto("/posts/42");',
  '  await page.goto("/dashboard#top");',
  "});",
);

const E2E_TESTKIT = lines(
  "export declare const client: any;",
  "export declare const page: any;",
  'export const firstJob = { _tag: "pulse/created" };',
);

const COVERAGE_FILES = {
  ...BASE_FILES,
  "packages/e2e/package.json": manifest("@x/e2e", { test: "bun test" }),
  "packages/e2e/src/admin.e2e.test.ts": E2E_TEST,
  "packages/e2e/src/session.testkit.ts": E2E_TESTKIT,
  "packages/e2e/src/ignored.ts": 'export const decoy = "/about";\n',
  "packages/wire/src/admin.ts": ADMIN_GROUP,
  "packages/wire/src/pulses.ts": PULSES_GROUP,
  "packages/wire/src/index.ts": JOBS,
  "packages/wire/src/pulses.contract.test.ts": 'export const covers = "/pulses";\n',
  "packages/web/src/routes/__root.tsx": route("__root"),
  "packages/web/src/routes/index.tsx": route("/"),
  "packages/web/src/routes/posts.$postId.tsx": route("/posts/$postId"),
  "packages/web/src/routes/_auth/dashboard.tsx": route("/_auth/dashboard"),
  "packages/web/src/routes/about.tsx": route("/about"),
  "packages/web/src/lib/settings.tsx": route("/settings"),
};

function checked(
  files: Readonly<Record<string, string>>,
  pack: Omit<E2eEnabledPack, "pack"> | Omit<E2eDisabledPack, "pack">,
) {
  const root = scratchRepo(files);
  const config = Starship.define({ workspaces: WORKSPACES, packs: [Starship.core()] });
  const policy = compilePolicy(
    config,
    Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir })),
  );
  return checkE2e(root, { pack: "e2e", ...pack }, policy, listRepoFiles(root));
}

const findingsOf = (report: ReturnType<typeof checkE2e>): ReadonlyArray<string> =>
  Array.map(
    report.findings,
    (finding) => `${finding.rule} ${finding.file ?? ""}: ${finding.detail}`,
  );

const targetIds = (...source: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.map(
    apiTargets([{ file: "api.ts", source: lines(...source) }]),
    ({ id, path }) => `${id} ${path}`,
  );

const JOURNEYS = { e2e: "bun src/run.ts", typecheck: "bun check" };

const ciWarnings = (
  files: Readonly<Record<string, string>>,
  rootScripts: Readonly<Record<string, string>> = {},
  scripts: Readonly<Record<string, string>> = JOURNEYS,
): ReadonlyArray<string> =>
  Array.map(
    checked(
      {
        ...BASE_FILES,
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "root",
            private: true,
            workspaces: ["packages/*"],
            scripts: rootScripts,
          }),
        ),
        "packages/e2e/package.json": manifest("@x/e2e", scripts),
        ...files,
      },
      { workspaces: ["@x/e2e"], coverage: false },
    ).warnings,
    (finding) => `${finding.rule} ${finding.file ?? ""}: ${finding.detail}`,
  );

const github = (...run: ReadonlyArray<string>) => ({
  ".github/workflows/ci.yml": lines("jobs:", "  verify:", "    steps:", ...run),
});

describe("starship check e2e", () => {
  test("e2e-scripts rejects --retry, --retries, --rerun-each, and --repeat-each in an E2E workspace's scripts unless they run each test once", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e", {
          test: "bun test --retry 3 src",
          flaky: "bun test --rerun-each=5",
          journeys: "e2e run --retries=2 --repeat-each 4",
          once: "bun test --retry=0 && e2e run --retries 0 --repeat-each 1",
          bare: "bun test --retry",
          other: "bun test --retryable --rerun-eachx=2",
        }),
      },
      { workspaces: ["@x/e2e"], coverage: false },
    );
    expect(findingsOf(report)).toEqual([
      'starship/e2e-no-retries packages/e2e/package.json: script "test" of E2E workspace @x/e2e passes --retry; E2E tests run once, so drop the flag or set it to 0.',
      'starship/e2e-no-retries packages/e2e/package.json: script "flaky" of E2E workspace @x/e2e passes --rerun-each; E2E tests run once, so drop the flag or set it to 0.',
      'starship/e2e-no-retries packages/e2e/package.json: script "journeys" of E2E workspace @x/e2e passes --retries; E2E tests run once, so drop the flag or set it to 0.',
      'starship/e2e-no-retries packages/e2e/package.json: script "journeys" of E2E workspace @x/e2e passes --repeat-each; E2E tests run once, so drop the flag or set it to 1.',
      'starship/e2e-no-retries packages/e2e/package.json: script "bare" of E2E workspace @x/e2e passes --retry; E2E tests run once, so drop the flag or set it to 0.',
    ]);
    expect(report.targets).toBeUndefined();
    expect(e2eSection(report).failures).toBe(5);
    expect(e2eSection(report).lines[0]).toStartWith('✗ e2e starship/e2e-no-retries: script "test"');
  });

  test("coverage false or absent skips target discovery and still checks the scripts", () => {
    const packs: ReadonlyArray<Omit<E2eEnabledPack, "pack">> = [
      { workspaces: ["@x/e2e"], coverage: false },
      { workspaces: ["@x/e2e"] },
    ];
    for (const pack of packs) {
      const report = checked(COVERAGE_FILES, pack);
      expect(report).toEqual({
        workspaces: 1,
        targets: undefined,
        covered: 0,
        exempt: 0,
        findings: [],
        warnings: [],
      });
      expect(e2eSection(report)).toEqual({
        lines: ["✓ e2e: 1 workspace(s), no retries, coverage off"],
        failures: 0,
      });
    }
  });

  test("covers API endpoints by typed client member chain or path literal, file routes by path, and union tags by string, reports the rest, and fails stale exemptions", () => {
    const report = checked(COVERAGE_FILES, {
      workspaces: ["@x/e2e"],
      coverage: {
        api: { package: "@x/wire" },
        routes: { package: "@x/web" },
        unions: [
          { package: "@x/wire", export: "Job" },
          { package: "@x/wire", export: "Missing" },
        ],
        exempt: [
          { target: "admin.endSessions", why: "Ends every session of a shared fixture user." },
          { target: "Job:run", why: "The worker cron sends it." },
          { target: "admin.listUsers", why: "Was flaky." },
          { target: "admin.gone", why: "Removed endpoint." },
        ],
      },
    });
    expect(findingsOf(report)).toEqual([
      "starship/config starship.config.ts: Starship.e2e coverage.unions names Missing, which no production file of @x/wire declares as a module-level const",
      "starship/e2e-uncovered packages/wire/src/admin.ts: admin.invite (POST /admin/invites) has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import calls it or requests POST /admin/invites.",
      "starship/e2e-uncovered packages/wire/src/pulses.ts: pulses.create (POST /pulses) has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import calls it or requests POST /pulses.",
      "starship/e2e-uncovered packages/web/src/routes/about.tsx: route /about has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import names its path.",
      'starship/e2e-uncovered packages/wire/src/index.ts: Job tag "heartbeat" has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import names it.',
      "starship/e2e-stale-exempt starship.config.ts: Starship.e2e coverage.exempt lists admin.listUsers, which an E2E test now covers.",
      "starship/e2e-stale-exempt starship.config.ts: Starship.e2e coverage.exempt lists admin.gone, which matches no API endpoint, route, or union tag.",
    ]);
    expect(report).toMatchObject({ workspaces: 1, targets: 12, covered: 6, exempt: 4 });
  });

  test("passes once every target is covered or exempt, and names the counts", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e"),
        "packages/e2e/src/pulses.e2e.test.ts": lines(
          "export {};",
          "await client.pulses.create();",
          'await fetch("/about");',
        ),
        "packages/wire/src/pulses.ts": PULSES_GROUP,
        "packages/web/src/routes/about.tsx": route("/about"),
        "packages/web/src/routes/posts.tsx": route("/posts/"),
      },
      {
        workspaces: ["@x/e2e"],
        coverage: {
          api: { package: "@x/wire" },
          routes: { package: "@x/web" },
          exempt: [{ target: "/posts/", why: "Lists every post." }],
        },
      },
    );
    expect(report.findings).toEqual([]);
    expect(e2eSection(report)).toEqual({
      lines: ["✓ e2e: 1 workspace(s), no retries, 2/3 target(s) declared, not run (1 exempt)"],
      failures: 0,
    });
  });

  test("covers an endpoint of a topLevel group by any call ending in .<endpoint>(...) or by its path, not by a bare reference", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e"),
        "packages/e2e/src/system.e2e.test.ts": lines(
          "export {};",
          "await client.health();",
          "await client.system.version();",
          'await fetch("/metrics");',
          "export const later = client.status;",
        ),
        "packages/wire/src/system.ts": lines(
          'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
          'export class SystemGroup extends HttpApiGroup.make("system", { topLevel: true })',
          '  .add(HttpApiEndpoint.get("health", "/health"))',
          '  .add(HttpApiEndpoint.get("version", "/version"))',
          '  .add(HttpApiEndpoint.get("metrics", "/metrics"))',
          '  .add(HttpApiEndpoint.get("status", "/status")) {}',
        ),
      },
      { workspaces: ["@x/e2e"], coverage: { api: { package: "@x/wire" } } },
    );
    expect(findingsOf(report)).toEqual([
      "starship/e2e-uncovered packages/wire/src/system.ts: system.status (GET /status) has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import calls it or requests GET /status.",
    ]);
    expect(report).toMatchObject({ targets: 4, covered: 3, exempt: 0 });
  });

  test("a disabled pack passes without discovering targets and prints its reason", () => {
    const { pack: _pack, ...disabled } = Starship.e2e({
      disabled: true,
      why: "The CLI has no deployed surface.",
    });
    const report = checked(COVERAGE_FILES, disabled);
    expect(report).toMatchObject({ workspaces: 0, targets: undefined, findings: [] });
    expect(e2eSection(report)).toEqual({
      lines: ["✓ e2e: disabled (The CLI has no deployed surface.)"],
      failures: 0,
    });
  });

  test("resolves HttpApiEndpoint and HttpApiGroup through named aliases, namespaces, and subpath imports", () => {
    const sources = {
      named: lines(
        'import { HttpApiEndpoint as Route, HttpApiGroup as Group } from "effect/http-api";',
        'export const Api = Group.make("api").add(Route.get("list", "/list"), Route.make("POST")("send", "/send"));',
      ),
      unstable: lines(
        'import { HttpApiEndpoint as Route, HttpApiGroup as Group } from "effect/unstable/httpapi";',
        'export const Api = Group.make("api").add(Route.get("list", "/list"), Route.post("send", "/send"));',
      ),
      platform: lines(
        'import { HttpApiEndpoint as Route, HttpApiGroup as Group } from "@effect/platform";',
        'export const Api = Group.make("api").add(Route.get("list", "/list"), Route.del("send", "/send"));',
      ),
      barrelNamespace: lines(
        'import * as Http from "effect/http-api";',
        'export const Api = Http.HttpApiGroup.make("api")',
        '  .add(Http.HttpApiEndpoint.get("list", "/list"))',
        '  .add(Http.HttpApiEndpoint.make("POST")("send", "/send"));',
      ),
      subpathNamespace: lines(
        'import * as Route from "effect/http-api/HttpApiEndpoint";',
        'import * as Group from "effect/unstable/httpapi/HttpApiGroup";',
        'export const Api = Group.make("api").add(Route.get("list", "/list"), Route.make("POST")("send", "/send"));',
      ),
      subpathNamed: lines(
        'import { get as getEp, make as makeEp } from "effect/http-api/HttpApiEndpoint";',
        'import { make as makeGroup } from "effect/http-api/HttpApiGroup";',
        'export const Api = makeGroup("api").add(getEp("list", "/list"), makeEp("POST")("send", "/send"));',
      ),
      bare: 'export const Api = HttpApiGroup.make("api").add(HttpApiEndpoint.get("list", "/list"), HttpApiEndpoint.post("send", "/send"));',
    };
    for (const [file, source] of Record.toEntries(sources)) {
      expect({ file, targets: apiTargets([{ file, source }]) }).toEqual({
        file,
        targets: [
          {
            id: "api.list",
            member: "api.list",
            call: undefined,
            method: "GET",
            path: "/list",
            file,
          },
          {
            id: "api.send",
            member: "api.send",
            call: undefined,
            method: file === "platform" ? "DELETE" : "POST",
            path: "/send",
            file,
          },
        ],
      });
    }
  });

  test("ignores a name that an import binds to another module, and an alias that only a type import declares", () => {
    expect(
      targetIds(
        'import { HttpApiEndpoint, HttpApiGroup } from "./local.ts";',
        'export const Api = HttpApiGroup.make("api").add(HttpApiEndpoint.get("list", "/list"));',
      ),
    ).toEqual([]);
    expect(
      targetIds(
        'import type { HttpApiEndpoint as Route } from "effect/http-api";',
        'import { type HttpApiGroup as Group } from "effect/http-api";',
        'export const Api = Group.make("api").add(Route.get("list", "/list"));',
      ),
    ).toEqual([]);
  });

  test("resolves Schema.TaggedStruct through named aliases, namespaces, and subpath imports", () => {
    const calls = {
      'import { Schema as S } from "effect";': "S.TaggedStruct",
      'import * as S from "effect/Schema";': "S.TaggedStruct",
      'import { TaggedStruct as TS } from "effect/Schema";': "TS",
      'import * as Fx from "effect";': "Fx.Schema.TaggedStruct",
      "": "Schema.TaggedStruct",
    };
    for (const [header, call] of Record.toEntries(calls)) {
      const source = lines(
        header,
        `const Run = ${call}("run", {});`,
        `export const Job = [Run, ${call}("stop", { Other: 1 })];`,
        `const Other = ${call}("other", {});`,
      );
      expect({ header, found: unionTargets([{ file: "jobs.ts", source }], "Job") }).toEqual({
        header,
        found: { tags: ["run", "stop"], file: "jobs.ts" },
      });
    }
  });

  test("attributes every endpoint to the group chain that adds it when one file declares several groups", () => {
    expect(
      targetIds(
        'import { HttpApiEndpoint as Route, HttpApiGroup as Group } from "effect/http-api";',
        'const listUsers = Route.get("list", "/users");',
        'const get = Route.get("get", "/users/:id");',
        'const health = Route.get("health", "/health");',
        'const orderRoutes = [Route.post("create", "/orders"), Route.delete("remove", "/orders/:id")];',
        'export class Users extends Group.make("users")',
        "  .add(listUsers.annotate(Title, 1), get)",
        "  .middleware(Auth)",
        "  .add(health) {}",
        'const orders = Group.make("orders").prefix("/v1").add(Route.get("list", "/orders"));',
        "export const Orders = orders",
        "  .annotate(Title, 2)",
        "  .add(...orderRoutes)",
        '  .pipe((group) => group.add(Route.get("search", "/orders/search")))',
        "  .add(health);",
        'export const orphan = Route.get("orphan", "/orphan");',
      ),
    ).toEqual([
      "users.list /users",
      "users.get /users/:id",
      "users.health /health",
      "orders.health /health",
      "orders.create /orders",
      "orders.remove /orders/:id",
      "orders.list /orders",
      "orders.search /orders/search",
      "orphan /orphan",
    ]);
  });

  test("attributes an endpoint outside every chain to the file's only group, and to none without one", () => {
    const endpoint = 'const list = HttpApiEndpoint.get("list", "/users");';
    expect(
      targetIds(endpoint, 'export const Users = register(HttpApiGroup.make("users"), list);'),
    ).toEqual(["users.list /users"]);
    expect(targetIds(endpoint)).toEqual(["list /users"]);
  });

  test("keeps same-named endpoints of two groups in one file apart, so covering one leaves the other uncovered", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e"),
        "packages/e2e/src/users.e2e.test.ts": "export {};\nawait client.users.list();\n",
        "packages/wire/src/api.ts": lines(
          'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
          'const listUsers = HttpApiEndpoint.get("list", "/users");',
          'export const Users = HttpApiGroup.make("users").add(listUsers);',
          'export const Orders = HttpApiGroup.make("orders").add(HttpApiEndpoint.get("list", "/orders"));',
        ),
      },
      { workspaces: ["@x/e2e"], coverage: { api: { package: "@x/wire" } } },
    );
    expect(findingsOf(report)).toEqual([
      "starship/e2e-uncovered packages/wire/src/api.ts: orders.list (GET /orders) has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import calls it or requests GET /orders.",
    ]);
    expect(report).toMatchObject({ targets: 2, covered: 1 });
  });

  test("keeps same-named endpoints without a group apart by path, and an exemption one of them still needs is not stale", () => {
    const files = {
      ...BASE_FILES,
      "packages/e2e/package.json": manifest("@x/e2e"),
      "packages/e2e/src/orders.e2e.test.ts": 'await fetch("/users");\n',
      "packages/wire/src/a-orders.ts": 'export const a = HttpApiEndpoint.get("list", "/orders");\n',
      "packages/wire/src/b-users.ts": 'export const b = HttpApiEndpoint.get("list", "/users");\n',
    };
    const api = { package: "@x/wire" };
    const open = checked(files, { workspaces: ["@x/e2e"], coverage: { api } });
    expect(findingsOf(open)).toEqual([
      "starship/e2e-uncovered packages/wire/src/a-orders.ts: list (GET /orders) has no E2E test: no *.e2e.test.* file, E2E testkit, or helper they import calls it or requests GET /orders.",
    ]);
    const exempt = [{ target: "list", why: "Orders need a paid fixture." }];
    const waived = checked(files, { workspaces: ["@x/e2e"], coverage: { api, exempt } });
    expect(waived.findings).toEqual([]);
  });

  test("fails when coverage.api, coverage.routes, or a coverage.unions export discovers no target", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e"),
        "packages/wire/src/index.ts": lines(
          'import { Schema } from "effect";',
          "export const Job = Schema.Union([Schema.String]);",
        ),
        "packages/web/src/routes/__root.tsx": route("__root"),
        "packages/web/src/pages/about.tsx": route("/about"),
      },
      {
        workspaces: ["@x/e2e"],
        coverage: {
          api: { package: "@x/wire" },
          routes: { package: "@x/web" },
          unions: [{ package: "@x/wire", export: "Job" }],
        },
      },
    );
    expect(findingsOf(report)).toEqual([
      "starship/config starship.config.ts: Starship.e2e coverage.api discovered 0 HttpApiEndpoint targets in @x/wire, so the step would check nothing",
      "starship/config starship.config.ts: Starship.e2e coverage.routes discovered 0 route targets in @x/web under src/routes, so the step would check nothing",
      "starship/config starship.config.ts: Starship.e2e coverage.unions discovered 0 Schema.TaggedStruct tags in Job of @x/wire, so the step would check nothing",
    ]);
    expect(report).toMatchObject({ targets: 0, covered: 0 });
    expect(e2eSection(report).failures).toBe(3);
  });

  test("warns without failing when CI workflow files exist and none runs the E2E workspace's tests", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e", JOURNEYS),
        ...github("      - run: bunx starship check --fast"),
        ".source/workflows/verify.ts": 'export const run = "bunx turbo run test";\n',
      },
      { workspaces: ["@x/e2e"], coverage: false },
    );
    expect(report.findings).toEqual([]);
    const section = e2eSection(report);
    expect(section.failures).toBe(0);
    expect(section.lines[0]).toBe("✓ e2e: 1 workspace(s), no retries, coverage off");
    expect(section.lines[1]).toStartWith(
      "! e2e (starship/e2e-not-in-ci): no step in .github/workflows/ci.yml, .source/workflows/verify.ts runs the tests of E2E workspace @x/e2e",
    );
    expect(ciWarnings({})).toEqual([]);
    expect(ciWarnings({ ".github/dependabot.yml": "version: 2\n" })).toEqual([]);
  });

  test("a CI step that runs the E2E tests directly, through a root script, or from the workspace directory silences the warning", () => {
    const root = {
      e2e: "bun --cwd packages/e2e run e2e",
      verify: "bun run check && bun run e2e",
    };
    for (const step of [
      ["      - run: bunx e2e run"],
      ["      - run: bun --cwd packages/e2e run e2e"],
      ["      - run: bun run e2e"],
      ["      - run: bun run verify"],
      ["      - run: bunx turbo run e2e"],
      ["      - run: bunx turbo run build e2e --filter='!@x/web'"],
      ["      - run: bunx turbo run e2e --filter=@x/e2e"],
      ["      - run: bun run --filter '*' e2e"],
      ["      - uses: ./.github/actions/e2e"],
      ["      - working-directory: packages/e2e", "        run: bun run e2e"],
      ["      - run: |", "          cd packages/e2e", "          bun run e2e"],
    ]) {
      expect({ step, warnings: ciWarnings(github(...step), root) }).toEqual({ step, warnings: [] });
    }
    expect(
      ciWarnings({ ".source/workflows/verify.ts": 'export const run = "bun run verify";\n' }, root),
    ).toEqual([]);
    expect(ciWarnings(github("      - run: bunx turbo run test"), {}, { test: "e2e run" })).toEqual(
      [],
    );
  });

  test("a comment, a typecheck, an excluded filter, an artifact path, or a script nobody calls is no E2E step", () => {
    const root = { e2e: "bun --cwd packages/e2e run e2e", verify: "bun run check" };
    for (const step of [
      ["      # - run: bun run e2e"],
      ["      - run: bun run verify # not bun run e2e"],
      ["      - run: bun --cwd packages/e2e run typecheck"],
      ["      - run: bunx turbo run e2e --filter='!@x/e2e'"],
      ["      - run: bunx turbo run e2e --filter=@x/web"],
      ["      - name: Upload the e2e report", "        path: packages/e2e/report"],
      ["      - run: bun run e2e:typecheck"],
      ["      - run: echo packages/e2e run"],
    ]) {
      expect({ step, count: ciWarnings(github(...step), root).length }).toEqual({ step, count: 1 });
    }
  });

  test("starship check runs the e2e step only when Starship.e2e() is declared", () => {
    const config: StarshipConfigInput = {
      workspaces: WORKSPACES,
      packs: [{ pack: "boundaries" }, { pack: "e2e", workspaces: ["@x/e2e"], coverage: false }],
    };
    const dir = scratchRepo({
      ...BASE_FILES,
      "packages/e2e/package.json": manifest("@x/e2e", { test: "bun test --retry 2" }),
      "starship.config.ts": `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(config))};\n`,
    });
    syncStarshipSkills(dir, true);
    const result = runCli(["check", "--only=e2e"], dir);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toStartWith(
      '✓ setup: valid\n✗ e2e starship/e2e-no-retries: script "test" of E2E workspace @x/e2e passes --retry',
    );
    expect(result.stdout).toContain("  explain: starship explain starship/e2e-no-retries");

    const without = Starship.define({ workspaces: WORKSPACES, packs: [Starship.boundaries()] });
    expect(enabledCheckSteps(without).has("e2e")).toBe(false);
    expect(
      enabledCheckSteps(
        Starship.define({
          workspaces: WORKSPACES,
          packs: [Starship.boundaries(), Starship.e2e({ workspaces: ["@x/e2e"] })],
        }),
      ).has("e2e"),
    ).toBe(true);
  });
});
