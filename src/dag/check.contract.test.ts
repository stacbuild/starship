import { Array, Record, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StarshipConfig, StarshipConfigInput } from "../core/index.ts";
import { CORE_RULE_META, Starship } from "../core/index.ts";
import type { DagFinding } from "./index.ts";
import { checkDag, DAG_RULE_META, findCycles, loadStarshipConfig } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(
  files: Readonly<Record<string, string>>,
  links: Readonly<Record<string, string>> = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-dag-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  for (const [rel, target] of Record.toEntries(links)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    symlinkSync(target, full);
  }
  return dir;
}

type PackageOptions = {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly exports?: unknown;
};

function pkg(name: string, options: PackageOptions = {}): string {
  return Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name, ...options }),
  );
}

const ws = (...names: ReadonlyArray<string>): Readonly<Record<string, string>> =>
  Record.fromEntries(Array.map(names, (name) => [name, "workspace:*"]));

const ROOT = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    name: "root",
    private: true,
    workspaces: ["packages/*", "apps/*"],
  }),
);

const EMPTY: StarshipConfig = Starship.define({
  workspaces: { packages: {} },
  packs: [Starship.core()],
});

const EVERYTHING: StarshipConfig = Starship.define({
  workspaces: { packages: {}, globs: { "**": { kind: "tooling" } } },
  packs: [Starship.core()],
});

const serverPathsConfig = (serverPaths: readonly [string, ...Array<string>]): StarshipConfig =>
  Starship.define({
    workspaces: {
      packages: {
        "@x/web": { kind: "ui", ui: { serverPaths, allowServer: ["@x/obs"] } },
        "@x/obs": { kind: "platform" },
      },
    },
    packs: [Starship.core()],
  });

const SHARED_COMPONENTS: StarshipConfig = Starship.define({
  workspaces: {
    packages: {
      "@x/web": { kind: "ui", ui: { serverPaths: ["src/server.ts"], allowServer: ["@x/orders"] } },
      "@x/admin": { kind: "ui" },
      "@x/forms": { kind: "ui", ui: { library: true } },
      "@x/buttons": { kind: "ui", ui: { library: true } },
      "@x/orders": { kind: "domain" },
      "@x/model": { kind: "shared" },
      "@x/api": { kind: "service" },
    },
  },
  packs: [Starship.core()],
});

const sharedComponents = (edges: Readonly<Record<string, ReadonlyArray<string>>>): string =>
  makeRepo({
    "package.json": ROOT,
    "apps/web/src/server.ts": "export {};\n",
    ...Record.fromEntries(
      Array.map(
        [
          ["@x/web", "apps/web"],
          ["@x/admin", "apps/admin"],
          ["@x/api", "apps/api"],
          ["@x/forms", "packages/forms"],
          ["@x/buttons", "packages/buttons"],
          ["@x/orders", "packages/orders"],
          ["@x/model", "packages/model"],
        ],
        ([name = "", dir = ""]) => [
          `${dir}/package.json`,
          pkg(name, { dependencies: ws(...(edges[name] ?? [])) }),
        ],
      ),
    ),
  });

const REPORTING: StarshipConfig = Starship.define({
  workspaces: {
    packages: {
      "@x/web": {
        kind: "ui",
        ui: { serverPaths: ["src/server.ts"], allowServer: ["@x/reporter"] },
      },
      "@x/admin": { kind: "ui", ui: { serverPaths: ["src/server.ts"], allowServer: [] } },
      "@x/worker": { kind: "service" },
      "@x/orders": { kind: "domain" },
      "@x/stripe": { kind: "vendor" },
      "@x/reporter": { kind: "platform", platform: { serviceOnly: true } },
      "@x/runtime": { kind: "platform", platform: { serviceOnly: true } },
      "@x/clock": { kind: "platform", platform: { serviceOnly: false } },
      "@x/model": { kind: "shared" },
      "@x/kit": { kind: "tooling" },
    },
  },
  packs: [Starship.core()],
});

const reporting = (
  field: "dependencies" | "devDependencies",
  edges: Readonly<Record<string, ReadonlyArray<string>>>,
): string =>
  makeRepo({
    "package.json": ROOT,
    "apps/web/src/server.ts": "export {};\n",
    "apps/admin/src/server.ts": "export {};\n",
    ...Record.fromEntries(
      Array.map(
        [
          ["@x/web", "apps/web"],
          ["@x/admin", "apps/admin"],
          ["@x/worker", "apps/worker"],
          ["@x/orders", "packages/orders"],
          ["@x/stripe", "packages/stripe"],
          ["@x/reporter", "packages/reporter"],
          ["@x/runtime", "packages/runtime"],
          ["@x/clock", "packages/clock"],
          ["@x/model", "packages/model"],
          ["@x/kit", "packages/kit"],
        ],
        ([name = "", dir = ""]) => [
          `${dir}/package.json`,
          pkg(name, { [field]: ws(...(edges[name] ?? [])) }),
        ],
      ),
    ),
  });

const zoned = (
  zones: ReadonlyArray<{ readonly name: string; readonly paths: readonly [string] }>,
): StarshipConfig =>
  Starship.define({
    workspaces: { packages: { "@x/web": { kind: "service", zones } } },
    packs: [Starship.core()],
  });

function rulesOf(findings: ReadonlyArray<DagFinding>): ReadonlyArray<string> {
  return Array.map(findings, (finding) => `${finding.rule} ${finding.file}`);
}

describe("checkDag workspace discovery", () => {
  test("discovers globbed, nested, direct, and object-form workspaces, skipping excluded, package-less, and node_modules directories", () => {
    const repo = makeRepo({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          workspaces: {
            packages: [
              "./apps/*",
              "tooling/*/packages/*/",
              "infra",
              "packages/*",
              "!packages/ignored",
              "libs/**",
            ],
          },
        }),
      ),
      "apps/api/package.json": pkg("@x/api"),
      "tooling/starship/packages/cli/package.json": pkg("@x/cli"),
      "tooling/starship/README.md": "# not a workspace\n",
      "infra/package.json": pkg("@x/infra", { dependencies: ws("@x/api") }),
      "packages/model/package.json": pkg("@x/model"),
      "packages/ignored/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/ignored" }),
      ),
      "packages/empty/README.md": "# no package.json\n",
      "libs/deep/util/package.json": pkg("@x/util"),
      "libs/deep/util/node_modules/dep/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "dep" }),
      ),
    });

    const report = checkDag(repo, EVERYTHING);
    expect(report.findings).toEqual([]);
    expect(
      Array.map(report.workspaces, (workspace) => `${workspace.name} ${workspace.dir}`),
    ).toEqual([
      "@x/api apps/api",
      "@x/cli tooling/starship/packages/cli",
      "@x/infra infra",
      "@x/model packages/model",
      "@x/util libs/deep/util",
    ]);
    expect(report.edges).toEqual([{ from: "@x/infra", to: "@x/api", field: "dependencies" }]);
  });

  test("includes symlinked workspaces once, never the root itself, and excludes nested workspaces under a negated directory", () => {
    const outside = makeRepo({
      "shared/package.json": pkg("@x/linked"),
    });
    const repo = makeRepo(
      {
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "root",
            workspaces: ["packages/**", "!packages/ignored", "apps/*"],
          }),
        ),
        "packages/model/package.json": pkg("@x/model"),
        "packages/ignored/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/ignored" }),
        ),
        "packages/ignored/nested/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/nested" }),
        ),
        "apps/api/package.json": pkg("@x/api", { dependencies: ws("@x/linked", "@x/model") }),
      },
      {
        "packages/linked": join(outside, "shared"),
        "packages/alias": "model",
      },
    );

    const report = checkDag(repo, EVERYTHING);
    expect(report.findings).toEqual([]);
    expect(
      Array.map(report.workspaces, (workspace) => `${workspace.name} ${workspace.dir}`),
    ).toEqual(["@x/api apps/api", "@x/linked packages/linked", "@x/model packages/model"]);

    const everything = checkDag(
      makeRepo({
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "root",
            workspaces: ["**"],
          }),
        ),
        "packages/model/package.json": pkg("@x/model"),
      }),
      EVERYTHING,
    );
    expect(everything.findings).toEqual([]);
    expect(Array.map(everything.workspaces, (workspace) => workspace.dir)).toEqual([
      "packages/model",
    ]);
  });

  test("returns an empty graph for a repository without a root package.json or a root name", () => {
    const empty = checkDag(makeRepo({ "README.md": "# repo\n" }), EMPTY);
    expect(empty.workspaces).toEqual([]);
    expect(empty.edges).toEqual([]);
    expect(empty.findings).toEqual([]);
    expect(
      checkDag(
        makeRepo({
          "package.json": Result.getOrThrow(
            Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ private: true }),
          ),
        }),
        EMPTY,
      ).findings,
    ).toEqual([]);
  });

  test("discovers a root package.json without workspaces as the repository's one workspace", () => {
    const solo = makeRepo({ "package.json": pkg("solo", { dependencies: { effect: "4.1.5" } }) });
    const undeclared = checkDag(solo, EMPTY);
    expect(undeclared.workspaces).toEqual([{ name: "solo", dir: "." }]);
    expect(rulesOf(undeclared.findings)).toEqual(["starship/undeclared-workspace package.json"]);
    const declared = checkDag(
      solo,
      Starship.define({
        workspaces: { packages: { solo: { kind: "tooling" } } },
        packs: [Starship.core()],
      }),
    );
    expect(Array.map(declared.workspaces, ({ name, dir }) => ({ name, dir }))).toEqual([
      { name: "solo", dir: "." },
    ]);
    expect(declared.edges).toEqual([]);
    expect(declared.findings).toEqual([]);
    const blocked = checkDag(
      makeRepo({
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "solo",
            starship: { kind: "tooling" },
          }),
        ),
      }),
      EMPTY,
    );
    expect(rulesOf(blocked.findings)).toEqual([
      "starship/workspace-manifest package.json",
      "starship/undeclared-workspace package.json",
    ]);
  });

  test("fails unreadable roots and workspaces, nameless and duplicate packages, and workspace: dependencies on unknown names", () => {
    const badRoot = checkDag(makeRepo({ "package.json": "{ nope" }), EMPTY);
    expect(rulesOf(badRoot.findings)).toEqual(["starship/workspace-manifest package.json"]);
    const badPatterns = checkDag(
      makeRepo({
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            workspaces: "packages/*",
          }),
        ),
      }),
      EMPTY,
    );
    expect(badPatterns.findings[0]?.detail).toContain('"workspaces" must be an array');

    const repo = makeRepo({
      "package.json": ROOT,
      "packages/broken/package.json": "{ nope",
      "packages/nameless/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ private: true }),
      ),
      "packages/numbers/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@x/numbers",
          dependencies: { effect: 4 },
        }),
      ),
      "packages/one/package.json": pkg("@x/same"),
      "packages/two/package.json": pkg("@x/same"),
      "apps/api/package.json": pkg("@x/api", {
        dependencies: { ...ws("@x/missing"), effect: "4.1.5" },
      }),
    });

    const report = checkDag(repo, EVERYTHING);
    expect(rulesOf(report.findings)).toEqual([
      "starship/workspace-manifest packages/broken/package.json",
      "starship/workspace-manifest packages/nameless/package.json",
      "starship/workspace-manifest packages/numbers/package.json",
      "starship/duplicate-name packages/two/package.json",
      "starship/unknown-dependency apps/api/package.json",
    ]);
    expect(report.findings[3]?.detail).toContain("packages/one/package.json");
    expect(report.findings[4]?.detail).toContain('"@x/missing"');
  });
});

describe("checkDag over starship.config.ts", () => {
  test("loads the root starship.config.ts, and reports a missing or invalid one as starship/config", () => {
    const declared = makeRepo({
      "package.json": ROOT,
      "packages/model/package.json": pkg("@x/model"),
      "starship.config.ts": Array.join(
        [
          'import type { StarshipConfigInput } from "@stacbuild/starship/core";',
          "export default {",
          '  workspaces: { packages: { "@x/model": { kind: "shared" } } },',
          '  packs: [{ pack: "core" }],',
          "} satisfies StarshipConfigInput;",
          "",
        ],
        "\n",
      ),
    });
    const report = checkDag(declared);
    expect(report.findings).toEqual([]);
    expect(report.workspaces).toEqual([
      { name: "@x/model", dir: "packages/model", kind: "shared" },
    ]);
    expect(report.workspaces).toEqual(report.policy?.workspaces ?? []);

    const missing = checkDag(makeRepo({ "package.json": ROOT }));
    expect(rulesOf(missing.findings)).toEqual(["starship/config starship.config.ts"]);
    expect(missing.findings[0]?.meta).toEqual(DAG_RULE_META["starship/config"]);
    expect(missing.policy).toBeUndefined();

    const invalid = makeRepo({
      "package.json": ROOT,
      "starship.config.ts": "export default { workspaces: { packages: {} }, packs: [] };\n",
    });
    const loaded = loadStarshipConfig(invalid);
    expect(loaded._tag).toBe("Failure");
    expect(checkDag(invalid).findings[0]?.detail).toContain("packs must include Starship.core()");
  });

  test("reports a leftover package.json starship block, undeclared and stale workspaces, and unused globs", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/model/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@x/model",
          starship: { kind: "shared" },
        }),
      ),
      "packages/orphan/package.json": pkg("@x/orphan"),
    });
    const config = Starship.define({
      workspaces: {
        packages: { "@x/model": { kind: "shared" }, "@x/gone": { kind: "domain" } },
        globs: { "libs/*": { kind: "tooling" } },
      },
      packs: [Starship.core()],
    });

    const report = checkDag(repo, config);
    expect(rulesOf(report.findings)).toEqual([
      "starship/workspace-manifest packages/model/package.json",
      "starship/undeclared-workspace packages/orphan/package.json",
      "starship/stale-workspace starship.config.ts",
      "starship/unused-glob starship.config.ts",
    ]);
    expect(report.findings[0]?.detail).toContain('declares a "starship" block');
    expect(report.findings[1]?.meta).toEqual(CORE_RULE_META["starship/undeclared-workspace"]);
    expect(report.workspaces).toEqual([
      { name: "@x/model", dir: "packages/model", kind: "shared" },
      { name: "@x/orphan", dir: "packages/orphan" },
    ]);
  });

  test("judges every dependency edge with @stacbuild/starship/core, attaching the rule metadata, the manifest, and the edge", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/orders/package.json": pkg("@x/orders", {
        dependencies: { ...ws("@x/stripe", "@x/model"), react: "19.0.0" },
        devDependencies: ws("@x/testing"),
      }),
      "packages/stripe/package.json": pkg("@x/stripe", { dependencies: ws("@x/testing") }),
      "packages/model/package.json": pkg("@x/model", { dependencies: ws("@x/stripe") }),
      "packages/testing/package.json": pkg("@x/testing"),
      "apps/api/package.json": pkg("@x/api", { dependencies: ws("@x/orders", "@x/stripe") }),
    });
    const config = Starship.define({
      workspaces: {
        packages: {
          "@x/orders": { kind: "domain" },
          "@x/stripe": { kind: "vendor" },
          "@x/model": { kind: "shared" },
          "@x/testing": { kind: "tooling" },
          "@x/api": { kind: "service" },
        },
      },
      packs: [
        Starship.core(),
        Starship.rules([
          {
            id: "x/no-react-in-domains",
            from: { kind: ["domain"] },
            deny: "react",
            why: "Domains stay transport-neutral.",
            ways: [{ safety: "care", text: "Move the UI into a ui package." }],
          },
        ]),
      ],
    });

    const report = checkDag(repo, config);
    expect(
      Array.map(report.findings, (finding) => [finding.rule, finding.file, finding.edge?.to ?? ""]),
    ).toEqual([
      ["starship/kind-matrix", "packages/model/package.json", "@x/stripe"],
      ["starship/domain-vendor-isolation", "packages/orders/package.json", "@x/stripe"],
      ["x/no-react-in-domains", "packages/orders/package.json", "react"],
      ["starship/tooling-no-prod-import", "packages/stripe/package.json", "@x/testing"],
    ]);
    expect(report.findings[1]).toEqual({
      rule: "starship/domain-vendor-isolation",
      file: "packages/orders/package.json",
      detail:
        "@x/orders (domain) must not use @x/stripe (vendor); only a service composes domain and vendor packages",
      meta: CORE_RULE_META["starship/domain-vendor-isolation"],
      edge: { from: "@x/orders", to: "@x/stripe", field: "dependencies" },
    });
    expect(report.edges).toContainEqual({
      from: "@x/orders",
      to: "@x/testing",
      field: "devDependencies",
    });
  });

  test("resolves file: paths and workspace:<name>@<range> aliases to the workspace they install", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "apps/api/package.json": pkg("@x/api"),
      "apps/web/package.json": pkg("@x/web"),
      "packages/model/package.json": pkg("@x/model", {
        dependencies: { local: "file:../../apps/api" },
      }),
      "packages/billing/package.json": pkg("@x/billing", {
        dependencies: { types: "file:../model", vendored: "file:./vendor/lib.tgz" },
      }),
      "apps/worker/package.json": pkg("@x/worker", {
        dependencies: {
          billing: "workspace:@x/billing@*",
          ui: "workspace:@x/web@^1.0.0",
          gone: "workspace:@x/gone@*",
        },
      }),
    });
    const config = Starship.define({
      workspaces: {
        packages: {
          "@x/api": { kind: "service" },
          "@x/web": { kind: "service" },
          "@x/worker": { kind: "service" },
          "@x/model": { kind: "shared" },
          "@x/billing": { kind: "domain" },
        },
      },
      packs: [Starship.core()],
    });

    const report = checkDag(repo, config);
    expect(report.edges).toEqual([
      { from: "@x/billing", to: "@x/model", field: "dependencies" },
      { from: "@x/model", to: "@x/api", field: "dependencies" },
      { from: "@x/worker", to: "@x/billing", field: "dependencies" },
      { from: "@x/worker", to: "@x/web", field: "dependencies" },
    ]);
    expect(Array.map(report.findings, (finding) => [finding.rule, finding.edge?.to ?? ""])).toEqual(
      [
        ["starship/kind-matrix", "@x/web"],
        ["starship/unknown-dependency", ""],
        ["starship/kind-matrix", "@x/api"],
      ],
    );
    expect(report.findings[1]?.detail).toContain('"@x/gone"');
  });

  test("reports a zone path that a broader zone declared before it already holds, and passes the specific-first order", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "apps/web/package.json": pkg("@x/web"),
    });
    const device = { name: "device", paths: ["src/web/device"] } as const;
    const web = { name: "web", paths: ["src/web"] } as const;

    const shadowed = checkDag(repo, zoned([web, device]));
    expect(shadowed.findings).toEqual([
      {
        rule: "starship/shadowed-zone",
        file: "starship.config.ts",
        detail:
          '"@x/web": zone "device" path "src/web/device" is never reached: zone "web" path "src/web" comes first and holds every file it holds',
        meta: CORE_RULE_META["starship/shadowed-zone"],
      },
    ]);
    expect(checkDag(repo, zoned([device, web])).findings).toEqual([]);
  });

  test("finds production cycles through aliased dependencies", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/a/package.json": pkg("@x/a", { dependencies: { bee: "file:../b" } }),
      "packages/b/package.json": pkg("@x/b", { dependencies: { ay: "workspace:@x/a@*" } }),
    });

    expect(checkDag(repo, EVERYTHING).cycles).toEqual([["@x/a", "@x/b", "@x/a"]]);
  });
});

describe("checkDag with ui libraries", () => {
  test("passes two apps that share components through a chain of ui libraries down to shared", () => {
    const report = checkDag(
      sharedComponents({
        "@x/web": ["@x/forms", "@x/buttons", "@x/orders", "@x/model"],
        "@x/admin": ["@x/forms"],
        "@x/forms": ["@x/buttons", "@x/model"],
        "@x/buttons": ["@x/model"],
      }),
      SHARED_COMPONENTS,
    );
    expect(report.findings).toEqual([]);
    expect(report.edges).toHaveLength(8);
  });

  test("rejects an app or a kind above shared under a library, an app under an app, a service over a library, and a cycle of libraries", () => {
    const report = checkDag(
      sharedComponents({
        "@x/web": ["@x/admin"],
        "@x/api": ["@x/buttons"],
        "@x/buttons": ["@x/forms"],
        "@x/forms": ["@x/buttons", "@x/orders", "@x/web"],
      }),
      SHARED_COMPONENTS,
    );
    expect(
      Array.map(report.findings, (finding) => [
        finding.rule,
        finding.edge?.from ?? "",
        finding.edge?.to,
      ]),
    ).toEqual([
      ["starship/kind-matrix", "@x/api", "@x/buttons"],
      ["starship/kind-matrix", "@x/web", "@x/admin"],
      ["starship/kind-matrix", "@x/forms", "@x/orders"],
      ["starship/kind-matrix", "@x/forms", "@x/web"],
      ["starship/cycle", "", undefined],
    ]);
    expect(report.findings.at(-1)?.detail).toBe(
      "production dependency cycle: @x/buttons -> @x/forms -> @x/buttons",
    );
  });
});

describe("checkDag with serviceOnly platform packages", () => {
  test("passes a service, a ui that lists it, another serviceOnly platform, and tooling, and lets it use plain platform packages", () => {
    const report = checkDag(
      reporting("dependencies", {
        "@x/worker": ["@x/reporter", "@x/runtime", "@x/orders"],
        "@x/web": ["@x/reporter"],
        "@x/runtime": ["@x/reporter", "@x/clock", "@x/model"],
        "@x/kit": ["@x/reporter"],
        "@x/orders": ["@x/clock"],
      }),
      REPORTING,
    );
    expect(report.findings).toEqual([]);
    expect(report.edges).toHaveLength(9);
  });

  test.each(["dependencies", "devDependencies"] as const)(
    "rejects a domain, a vendor, a shared, and a plain platform package, and a ui that does not list it, in %s",
    (field) => {
      const caller = ["@x/reporter"];
      const { findings } = checkDag(
        reporting(field, {
          "@x/orders": caller,
          "@x/stripe": caller,
          "@x/model": caller,
          "@x/clock": caller,
          "@x/admin": caller,
        }),
        REPORTING,
      );
      expect(
        Record.fromEntries(Array.map(findings, ({ edge, rule }) => [edge?.from ?? "", rule])),
      ).toEqual({
        "@x/admin": "starship/ui-browser-boundary",
        "@x/orders": "starship/kind-matrix",
        "@x/stripe": "starship/kind-matrix",
        "@x/model": "starship/kind-matrix",
        "@x/clock": "starship/kind-matrix",
      });
      expect(Array.filter(findings, ({ edge }) => edge?.from === "@x/orders")[0]?.detail).toBe(
        "@x/orders (domain) must not use @x/reporter (platform); it declares platform: { serviceOnly: true }, so only service packages, the ui.serverPaths of a ui package whose ui.allowServer lists it, other serviceOnly platform packages, and tooling use it",
      );
    },
  );

  test("rejects a platform config on every other kind", () => {
    for (const kind of ["service", "ui", "domain", "vendor", "shared", "tooling"] as const) {
      expect(() =>
        Starship.define({
          workspaces: { packages: { "@x/a": { kind, platform: { serviceOnly: true } } } },
          packs: [Starship.core()],
        }),
      ).toThrow(`"@x/a": "platform" is allowed only on kind "platform", not "${kind}"`);
    }
  });
});

describe("checkDag cycles, ui.serverPaths, and db slices", () => {
  test("reports each production cycle once with its full path and ignores devDependency loops", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/b/package.json": pkg("@x/b", { peerDependencies: ws("@x/a") }),
      "packages/a/package.json": pkg("@x/a", { dependencies: ws("@x/b", "@x/c") }),
      "packages/c/package.json": pkg("@x/c", { optionalDependencies: ws("@x/a") }),
      "packages/self/package.json": pkg("@x/self", { dependencies: ws("@x/self") }),
      "packages/dev-a/package.json": pkg("@x/dev-a", { devDependencies: ws("@x/dev-b") }),
      "packages/dev-b/package.json": pkg("@x/dev-b", { devDependencies: ws("@x/dev-a") }),
    });

    const report = checkDag(repo, EVERYTHING);
    expect(report.cycles).toEqual([
      ["@x/a", "@x/b", "@x/a"],
      ["@x/a", "@x/c", "@x/a"],
      ["@x/self", "@x/self"],
    ]);
    expect(report.findings).toEqual([
      {
        rule: "starship/cycle",
        file: "packages/a/package.json",
        detail: "production dependency cycle: @x/a -> @x/b -> @x/a",
        meta: CORE_RULE_META["starship/cycle"],
      },
      {
        rule: "starship/cycle",
        file: "packages/a/package.json",
        detail: "production dependency cycle: @x/a -> @x/c -> @x/a",
        meta: CORE_RULE_META["starship/cycle"],
      },
      {
        rule: "starship/cycle",
        file: "packages/self/package.json",
        detail: "production dependency cycle: @x/self -> @x/self",
        meta: CORE_RULE_META["starship/cycle"],
      },
    ]);
  });

  test("findCycles rotates each cycle to start at its smallest name regardless of entry point", () => {
    const graph = new Map([
      ["z", ["y"]],
      ["y", ["x"]],
      ["x", ["z"]],
    ]);
    expect(findCycles(graph)).toEqual({ cycles: [["x", "z", "y", "x"]], truncated: false });
  });

  test("lists every elementary cycle when cycles overlap, and stops at the limit", () => {
    const graph = new Map([
      ["a", ["b", "c"]],
      ["b", ["c"]],
      ["c", ["a"]],
    ]);
    expect(findCycles(graph)).toEqual({
      cycles: [
        ["a", "b", "c", "a"],
        ["a", "c", "a"],
      ],
      truncated: false,
    });
    expect(findCycles(graph, 1)).toEqual({ cycles: [["a", "b", "c", "a"]], truncated: true });

    const repo = makeRepo({
      "package.json": ROOT,
      "packages/a/package.json": pkg("@x/a", { dependencies: ws("@x/b", "@x/c") }),
      "packages/b/package.json": pkg("@x/b", { dependencies: ws("@x/c") }),
      "packages/c/package.json": pkg("@x/c", { dependencies: ws("@x/a") }),
    });
    expect(Array.map(checkDag(repo, EVERYTHING).findings, (finding) => finding.detail)).toEqual([
      "production dependency cycle: @x/a -> @x/b -> @x/c -> @x/a",
      "production dependency cycle: @x/a -> @x/c -> @x/a",
    ]);
  });

  test("fails each ui.serverPaths entry that matches no file in the ui package", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "apps/web/package.json": pkg("@x/web", { dependencies: ws("@x/obs") }),
      "apps/web/src/server.ts": "export {};\n",
      "apps/web/node_modules/dep/src/edge.ts": "export {};\n",
      "packages/obs/package.json": pkg("@x/obs"),
    });
    expect(checkDag(repo, serverPathsConfig(["src/server.ts", "./src/"])).findings).toEqual([]);
    const report = checkDag(
      repo,
      serverPathsConfig(["src/server.ts", "src/edge.ts", "src/missing/**"]),
    );
    expect(rulesOf(report.findings)).toEqual([
      "starship/ui-server-paths starship.config.ts",
      "starship/ui-server-paths starship.config.ts",
    ]);
    expect(report.findings[0]?.detail).toBe(
      'ui.serverPaths entry "src/edge.ts" matches no file in apps/web',
    );
  });

  test("requires the database package to export each owner's schema slice and no two owners to share one", () => {
    const input: StarshipConfigInput = {
      workspaces: {
        packages: {
          "@x/db": { kind: "platform" },
          "@x/billing": { kind: "domain", db: "billing" },
          "@x/orders": { kind: "domain", db: "orders" },
          "@x/ledger": { kind: "vendor", db: "orders" },
        },
      },
      packs: [{ pack: "core" }, { pack: "database", package: "@x/db" }],
    };
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/db/package.json": pkg("@x/db", {
        exports: { ".": "./src/index.ts", "./schema/billing": "./src/schema/billing.ts" },
      }),
      "packages/billing/package.json": pkg("@x/billing", { dependencies: ws("@x/db") }),
      "packages/orders/package.json": pkg("@x/orders", { dependencies: ws("@x/db") }),
      "packages/ledger/package.json": pkg("@x/ledger", { dependencies: ws("@x/db") }),
    });

    const report = checkDag(repo, Starship.define(input));
    expect(Array.map(report.findings, (finding) => finding.rule)).toEqual([
      "starship/db-unique-owner",
      "starship/db-missing-export",
      "starship/db-missing-export",
    ]);
    expect(report.findings[1]?.detail).toContain('exports no "./schema/orders" subpath');
  });
});
