import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { E2eDisabledPack, E2eEnabledPack, StarshipConfigInput } from "../core/index.ts";
import { compilePolicy, Starship } from "../core/index.ts";
import { discoverWorkspaces, listRepoFiles } from "../dag/index.ts";
import { checkE2e, e2eSection } from "./e2e.ts";
import { enabledCheckSteps, runCli } from "./index.ts";
import { linkStarshipSkills } from "./skills.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const lines = (...parts: ReadonlyArray<string>): string => `${parts.join("\n")}\n`;

function scratchRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-cli-e2e-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const manifest = (name: string, scripts: Readonly<Record<string, string>> = {}): string =>
  JSON.stringify({ name, scripts });

const WORKSPACES: StarshipConfigInput["workspaces"] = {
  packages: {
    "@x/e2e": { kind: "tooling" },
    "@x/wire": { kind: "shared" },
    "@x/web": { kind: "service" },
  },
};

const BASE_FILES = {
  "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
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
    `export const Route = createFileRoute(${JSON.stringify(path)})({});`,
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
    discoverWorkspaces(root).workspaces.map(({ name, dir }) => ({ name, dir })),
  );
  return checkE2e(root, { pack: "e2e", ...pack }, policy, listRepoFiles(root));
}

const findingsOf = (report: ReturnType<typeof checkE2e>): ReadonlyArray<string> =>
  report.findings.map((finding) => `${finding.rule} ${finding.file ?? ""}: ${finding.detail}`);

describe("starship check e2e", () => {
  test("e2e-scripts rejects --retry, --retries, --rerun-each, and --repeat-each in an E2E workspace's scripts unless they run each test once", () => {
    const report = checked(
      {
        ...BASE_FILES,
        "packages/e2e/package.json": manifest("@x/e2e", {
          test: "bun test --retry 3 src",
          flaky: "bun test --rerun-each=5",
          pw: "playwright test --retries=2 --repeat-each 4",
          once: "bun test --retry=0 && playwright test --retries 0 --repeat-each 1",
          bare: "bun test --retry",
          other: "bun test --retryable --rerun-eachx=2",
        }),
      },
      { workspaces: ["@x/e2e"], coverage: false },
    );
    expect(findingsOf(report)).toEqual([
      'starship/e2e-no-retries packages/e2e/package.json: script "test" of E2E workspace @x/e2e passes --retry; E2E tests run once, so drop the flag or set it to 0.',
      'starship/e2e-no-retries packages/e2e/package.json: script "flaky" of E2E workspace @x/e2e passes --rerun-each; E2E tests run once, so drop the flag or set it to 0.',
      'starship/e2e-no-retries packages/e2e/package.json: script "pw" of E2E workspace @x/e2e passes --retries; E2E tests run once, so drop the flag or set it to 0.',
      'starship/e2e-no-retries packages/e2e/package.json: script "pw" of E2E workspace @x/e2e passes --repeat-each; E2E tests run once, so drop the flag or set it to 1.',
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
      "starship/e2e-uncovered packages/wire/src/admin.ts: admin.invite (/admin/invites) has no E2E test: no *.e2e.test.* file or E2E testkit calls it or names its path.",
      "starship/e2e-uncovered packages/wire/src/pulses.ts: pulses.create (/pulses) has no E2E test: no *.e2e.test.* file or E2E testkit calls it or names its path.",
      "starship/e2e-uncovered packages/web/src/routes/about.tsx: route /about has no E2E test: no *.e2e.test.* file or E2E testkit calls it or names its path.",
      'starship/e2e-uncovered packages/wire/src/index.ts: Job tag "heartbeat" has no E2E test: no *.e2e.test.* file or E2E testkit calls it or names its path.',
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
      lines: ["✓ e2e: 1 workspace(s), no retries, 2/3 target(s) covered, 1 exempt"],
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
      "starship/e2e-uncovered packages/wire/src/system.ts: system.status (/status) has no E2E test: no *.e2e.test.* file or E2E testkit calls it or names its path.",
    ]);
    expect(report).toMatchObject({ targets: 4, covered: 3, exempt: 0 });
  });

  test("starship check runs the e2e step only when Starship.e2e() is declared", () => {
    const config: StarshipConfigInput = {
      workspaces: WORKSPACES,
      packs: [{ pack: "boundaries" }, { pack: "e2e", workspaces: ["@x/e2e"], coverage: false }],
    };
    const dir = scratchRepo({
      ...BASE_FILES,
      "packages/e2e/package.json": manifest("@x/e2e", { test: "bun test --retry 2" }),
      "starship.config.ts": `export default ${JSON.stringify(config, null, 2)};\n`,
    });
    linkStarshipSkills(dir, true);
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
