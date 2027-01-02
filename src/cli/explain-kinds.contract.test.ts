import { Array, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StarshipConfigInput } from "../core/index.ts";
import { runCli } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

function makeRepo(
  config: StarshipConfigInput | undefined,
  packages: Readonly<Record<string, string>> = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-kinds-"));
  dirs.push(dir);
  const files: ReadonlyArray<readonly [string, string]> = [
    ["package.json", json({ name: "acme", workspaces: ["apps/*", "packages/*", "tooling/*"] })],
    ...(config === undefined
      ? []
      : [["starship.config.ts", `export default ${json(config)};\n`] as const]),
    ...Array.map(
      Record.toEntries(packages),
      ([name, rel]) => [`${rel}/package.json`, json({ name })] as const,
    ),
  ];
  for (const [rel, content] of files) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

const rowOf = (stdout: string, label: string): ReadonlyArray<string> =>
  Array.flatMap(String.split(stdout, "\n\n"), (block) =>
    String.startsWith(`${label}: {`)(block)
      ? Array.map(Array.drop(String.split(block, "\n"), 1), String.trim)
      : [],
  );

describe("starship explain kinds", () => {
  test("prints what every kind and modifier may use and what uses it, without a starship.config.ts", () => {
    const { exitCode, stdout, stderr } = runCli(["explain", "kinds"], makeRepo(undefined));
    expect(exitCode).toBe(0);
    expect(stderr).toContain("starship.config.ts is missing");
    expect(stderr).toContain("Its packs, packages, and rules are not listed.");
    expect(stdout).not.toContain("Packs in starship.config.ts");

    expect(rowOf(stdout, "platform (serviceOnly)")).toEqual([
      "may use:  shared, platform, platform (serviceOnly), e2e [dev], tooling [dev]",
      "used by:  platform (serviceOnly), service, ui (app) [server], e2e, tooling",
    ]);
    expect(rowOf(stdout, "domain")).toEqual([
      "may use:  shared, platform, e2e [dev], tooling [dev]",
      "used by:  service, ui (app) [server], tooling",
    ]);
    expect(rowOf(stdout, "wire")).toEqual([
      "may use:  shared, wire, e2e [dev], tooling [dev]",
      "used by:  wire, service, ui (app), ui (library), e2e, tooling",
    ]);
    expect(rowOf(stdout, "ui (app)")[0]).toBe(
      "may use:  shared, wire, platform [server], platform (serviceOnly) [server], vendor [server], domain [server], ui (library), e2e [dev], tooling [dev]",
    );
    expect(rowOf(stdout, "ui (library)")[1]).toBe("used by:  ui (app), ui (library), tooling");
    expect(rowOf(stdout, "e2e")[0]).toBe(
      "may use:  shared, wire, platform, platform (serviceOnly), e2e, tooling",
    );
    for (const label of ["shared", "platform", "vendor", "service", "tooling"]) {
      expect(rowOf(stdout, label)).toHaveLength(2);
    }
  });

  test("adds the packs, the packages with their modifiers, and the custom and pack rules of starship.config.ts, and dag --rules prints the same", () => {
    const dir = makeRepo(
      {
        workspaces: {
          packages: {
            "@acme/web": {
              kind: "ui",
              ui: { serverPaths: ["src/server"], allowServer: ["@acme/reporter"] },
            },
            "@acme/orders": { kind: "domain", db: "orders" },
            "@acme/reporter": { kind: "platform", platform: { serviceOnly: true } },
            "@acme/sellers": { kind: "vendor", vendor: { parsers: true, drivers: true } },
            "@acme/db": { kind: "platform" },
            "@acme/e2e": { kind: "tooling" },
          },
          globs: { "packages/wire": { kind: "shared", wire: true } },
        },
        packs: [
          { pack: "core" },
          { pack: "database", package: "@acme/db", banOrmInShells: ["drizzle-orm"] },
          { pack: "effect", hosts: ["@acme/reporter"] },
          { pack: "e2e", workspaces: ["@acme/e2e"], allowImports: ["@acme/db/runtime"] },
          {
            pack: "externalImports",
            bans: [
              { packages: ["@sentry/*"], from: { kind: ["domain", "vendor"] }, why: "Report it." },
            ],
            allowFrameworks: [{ packages: ["react"], from: "@acme/reporter", why: "Mail." }],
          },
          {
            pack: "rules",
            rules: [
              {
                id: "acme/no-pad",
                from: { kind: ["domain"] },
                deny: ["left-pad", { kind: ["vendor"] }],
                why: "Pad it yourself.",
                ways: [{ safety: "care", text: "Use padStart." }],
                allowTests: true,
              },
            ],
          },
        ],
      },
      {
        "@acme/web": "apps/web",
        "@acme/orders": "packages/orders",
        "@acme/reporter": "packages/reporter",
        "@acme/sellers": "packages/sellers",
        "@acme/db": "packages/db",
        "@acme/wire": "packages/wire",
        "@acme/e2e": "tooling/e2e",
      },
    );
    const explained = runCli(["explain", "kinds"], join(dir, "packages/orders"));
    expect(explained.exitCode).toBe(0);
    expect(explained.stderr).toBe("");
    for (const line of [
      "  core, database, effect, e2e, externalImports, rules",
      '  @acme/web (apps/web): ui {"ui":{"serverPaths":["src/server"],"allowServer":["@acme/reporter"]}}',
      '  @acme/orders (packages/orders): domain {"db":"orders"}',
      '  @acme/reporter (packages/reporter): platform {"platform":{"serviceOnly":true}}',
      '  @acme/sellers (packages/sellers): vendor {"vendor":{"parsers":true,"drivers":true}}',
      "  @acme/db (packages/db): platform",
      '  @acme/wire (packages/wire): shared {"wire":true}',
      "  @acme/e2e (tooling/e2e): tooling e2e",
      "  acme/no-pad: every domain package must not use left-pad, every vendor package outside tests. Pad it yourself.",
      "  database: a domain or vendor package uses @acme/db only when it declares a db slice.",
      "  database: only service, ui, and tooling packages, @acme/reporter, and tests import @acme/db/runtime.",
      "  database: service and ui packages must not import drizzle-orm outside tests.",
      "  database: an E2E workspace imports @acme/db only through allowImports.",
      "  e2e: @acme/e2e may also import @acme/db/runtime.",
      "  externalImports: every domain or vendor package must not import @sentry/*. Report it.",
      "  externalImports: @acme/reporter may import react. Mail.",
    ]) {
      expect(String.split(explained.stdout, "\n")).toContain(line);
    }
    expect(runCli(["dag", "--rules"], dir)).toEqual(explained);
  });

  test("dag --rules takes no other flag, and explain takes one argument", () => {
    const dir = makeRepo(undefined);
    expect(runCli(["dag", "--rules", "--json"], dir)).toMatchObject({ exitCode: 1, stdout: "" });
    expect(runCli(["explain", "kinds", "extra"], dir)).toMatchObject({ exitCode: 1, stdout: "" });
  });
});
