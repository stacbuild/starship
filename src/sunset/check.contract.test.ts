import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  activeSunsets,
  checkSunsets,
  quarantinedPaths,
  sunsetImportWaivers,
  sunsetLintOverrides,
  sunsetOwnershipWaivers,
  sunsetsJsonSchema,
} from "./index.ts";

const SCHEMA_FILE = resolve(import.meta.dir, "../../schemas/sunsets.schema.json");
const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-sunset-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function lintEntry(
  id: string,
  paths: string,
  waivers: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    `- id: ${id}`,
    `  paths: [${paths}]`,
    "  reason: Legacy code predates the rule.",
    "  trigger: { kind: state, check: Legacy code rewritten }",
    '  expires: "2026-07-01"',
    "  remove: Rewrite the legacy code.",
    "  owner: alice",
    "  waiveLint:",
    ...waivers.map((waiver) => `    - ${waiver}`),
  ];
}

function ownershipEntry(
  id: string,
  paths: string,
  waivers: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    `- id: ${id}`,
    `  paths: [${paths}]`,
    "  reason: The vendor package has no oracles yet.",
    "  trigger: { kind: state, check: Vendor oracles own the package }",
    '  expires: "2026-07-01"',
    "  remove: Write the vendor oracles.",
    "  owner: alice",
    "  waiveOwnership:",
    ...waivers.map((path) => `    - { path: ${path} }`),
  ];
}

function waiverEntry(
  id: string,
  paths: string,
  manifest: string,
  expires: string,
): ReadonlyArray<string> {
  return [
    `- id: ${id}`,
    `  paths: [${paths}]`,
    "  reason: The worker reuses API code.",
    "  trigger: { kind: state, check: Shared code moved }",
    `  expires: "${expires}"`,
    "  remove: Move the shared code.",
    "  owner: alice",
    "  waiveDagEdges:",
    `    - { manifest: ${manifest}, dependency: "@x/api", field: dependencies }`,
    "  waiveImports:",
    `    - { manifest: ${manifest}, specifier: "@x/api/client" }`,
  ];
}

describe("@stacbuild/starship/sunset", () => {
  test("committed sunsets.schema.json matches sunsetsJsonSchema() byte-for-byte", () => {
    const expected = `${JSON.stringify(sunsetsJsonSchema(), null, 2)}\n`;
    const actual = readFileSync(SCHEMA_FILE, "utf8");
    expect(actual).toBe(expected);
  });

  test("accepts explicit empty array and valid entries including brace globs", () => {
    const emptyRepo = makeRepo({ "sunsets.yaml": "[]\n" });
    expect(checkSunsets(emptyRepo, { today: "2026-06-01" }).findings).toEqual([]);

    const repo = makeRepo({
      "package.json": JSON.stringify({ packageManager: "bun@1.4.4" }),
      "src/hack.ts": "export const x = 1;\n",
      "src/hack.json": "{}\n",
      "sunsets.yaml": [
        "- id: temp-hack",
        "  paths:",
        "    - src/{hack.ts,hack.json}",
        "  reason: Temporary compatibility shim.",
        "  trigger:",
        "    kind: semver",
        "    package: bun",
        '    condition: ">=1.5.0"',
        "  quarantine: true",
        "  remove: Delete src/hack.ts.",
        "  owner: alice",
      ].join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.count).toBe(1);
    expect(report.findings).toEqual([]);
    expect(quarantinedPaths(repo)).toEqual(["src/{hack.ts,hack.json}"]);
  });

  test("reads exact DAG and import waivers, requires their manifest in paths, and leaves only clean entries active", () => {
    const repo = makeRepo({
      "apps/worker/package.json": "{}\n",
      "apps/api/package.json": "{}\n",
      "sunsets.yaml": [
        ...waiverEntry(
          "covered",
          "apps/worker/package.json",
          "./apps/worker/package.json",
          "2026-07-01",
        ),
        ...waiverEntry("by-directory", "apps/worker", "apps/worker/package.json", "2026-07-01"),
        ...waiverEntry(
          "uncovered",
          "apps/api/package.json",
          "apps/worker/package.json",
          "2026-07-01",
        ),
        ...waiverEntry(
          "expired",
          "apps/worker/package.json",
          "apps/worker/package.json",
          "2026-06-01",
        ),
      ].join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.findings.map((finding) => `${finding.id} ${finding.kind}`)).toEqual([
      "uncovered schema",
      "expired expired",
    ]);
    expect(report.findings[0]?.detail).toBe(
      "waiver manifest apps/worker/package.json is not covered by this entry's paths",
    );
    expect(activeSunsets(report).map((sunset) => sunset.id)).toEqual(["covered", "by-directory"]);
    expect(
      activeSunsets(checkSunsets(repo, { today: "2026-06-01", warnDue: true })).map(
        (sunset) => sunset.id,
      ),
    ).toEqual(["covered", "by-directory", "expired"]);
    expect(sunsetImportWaivers(repo)).toEqual([
      { sunset: "covered", manifest: "apps/worker/package.json", specifier: "@x/api/client" },
      { sunset: "by-directory", manifest: "apps/worker/package.json", specifier: "@x/api/client" },
      { sunset: "uncovered", manifest: "apps/worker/package.json", specifier: "@x/api/client" },
      { sunset: "expired", manifest: "apps/worker/package.json", specifier: "@x/api/client" },
    ]);
  });

  test("reads the ledger a custom file names, and every reader defaults to sunsets.yaml", () => {
    const repo = makeRepo({
      "apps/worker/package.json": "{}\n",
      "src/legacy.ts": "",
      "sunsets.yaml": "[]\n",
      "ops/sunsets.yaml": [
        ...waiverEntry(
          "covered",
          "apps/worker/package.json",
          "apps/worker/package.json",
          "2026-07-01",
        ),
        ...lintEntry("legacy", "src/legacy.ts", ["{ rule: no-console, path: src/legacy.ts }"]),
        "  quarantine: true",
      ].join("\n"),
    });
    const file = "ops/sunsets.yaml";

    expect(checkSunsets(repo, { today: "2026-06-01", file }).count).toBe(2);
    expect(sunsetImportWaivers(repo, file)).toEqual([
      { sunset: "covered", manifest: "apps/worker/package.json", specifier: "@x/api/client" },
    ]);
    expect(sunsetLintOverrides(repo, file)).toEqual([
      { files: ["src/legacy.ts", "src/legacy.ts/**"], rules: { "no-console": "off" } },
    ]);
    expect(quarantinedPaths(repo, file)).toEqual(["src/legacy.ts"]);
    expect(checkSunsets(repo, { today: "2026-06-01" }).count).toBe(0);
    expect(sunsetImportWaivers(repo)).toEqual([]);
    expect(quarantinedPaths(repo)).toEqual([]);

    const missing = checkSunsets(repo, { today: "2026-06-01", file: "ops/missing.yaml" });
    expect(missing.findings).toEqual([
      {
        level: "fail",
        kind: "schema",
        id: "ops/missing.yaml",
        detail: "missing",
        handoff:
          "Create `ops/missing.yaml` (write `[]` explicitly when no workarounds exist); `starship init` scaffolds the default `sunsets.yaml`.",
      },
    ]);
  });

  test("turns lint waivers into one Oxlint override per path with every waived rule off", () => {
    const repo = makeRepo({
      "apps/web/src/legacy.ts": "",
      "apps/web/src/old/a.ts": "",
      "sunsets.yaml": [
        ...lintEntry("web-legacy", "apps/web/src", [
          "{ rule: starship/no-ambient-env, path: apps/web/src/legacy.ts }",
          "{ rule: no-console, path: ./apps/web/src/old/ }",
          "{ rule: starship/external-imports, path: apps/web/src/legacy.ts }",
        ]),
        ...lintEntry("web-tests", "apps/web/src/legacy.ts", [
          "{ rule: bun:test/expect-expect, path: apps/web/src/legacy.ts }",
        ]),
      ].join("\n"),
    });

    expect(checkSunsets(repo, { today: "2026-06-01" }).findings).toEqual([]);
    expect(sunsetLintOverrides(repo)).toEqual([
      {
        files: ["apps/web/src/legacy.ts", "apps/web/src/legacy.ts/**"],
        rules: {
          "bun:test/expect-expect": "off",
          "starship/external-imports": "off",
          "starship/no-ambient-env": "off",
        },
      },
      { files: ["apps/web/src/old", "apps/web/src/old/**"], rules: { "no-console": "off" } },
    ]);
    expect(sunsetLintOverrides(makeRepo({ "sunsets.yaml": "[]\n" }))).toEqual([]);
  });

  test("fails lint waivers whose path matches no file, falls outside the entry's paths, or leaves the repository, and rule names that are not rule names", () => {
    const repo = makeRepo({
      "packages/x/src/y.ts": "",
      "apps/web/src/legacy.ts": "",
      "sunsets.yaml": lintEntry("broken", "packages/x", [
        "{ rule: no-console, path: packages/x/src/missing.ts }",
        "{ rule: no-console, path: apps/web/src/legacy.ts }",
        "{ rule: no-console, path: ../outside.ts }",
      ]).join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.findings.map((finding) => [finding.kind, finding.detail])).toEqual([
      [
        "orphan",
        "lint waiver no-console at packages/x/src/missing.ts matches no tracked repository file",
      ],
      [
        "schema",
        "lint waiver no-console at apps/web/src/legacy.ts is not covered by this entry's paths",
      ],
      ["schema", "lint waiver no-console at ../outside.ts must stay a repo-relative path"],
    ]);
    expect(activeSunsets(report)).toEqual([]);

    const badRule = makeRepo({
      "src/a.ts": "",
      "sunsets.yaml": lintEntry("bad-rule", "src/a.ts", [
        '{ rule: "No Console", path: src/a.ts }',
      ]).join("\n"),
    });
    expect(checkSunsets(badRule, { today: "2026-06-01" }).findings[0]?.detail).toContain(
      "schema mismatch",
    );
    expect(() => sunsetLintOverrides(badRule)).toThrow(
      /^sunsets\.yaml is invalid, so Starship cannot read its waivers: schema mismatch: /,
    );
  });

  test("reads ownership waivers as normalized repository paths, each once, and fails those that match no file, fall outside the entry's paths, or leave the repository", () => {
    const repo = makeRepo({
      "packages/kliva/src/rain.ts": "",
      "packages/kliva/src/http/client.ts": "",
      "sunsets.yaml": ownershipEntry("kliva-staging", "packages/kliva", [
        "./packages/kliva/src/",
        "packages/kliva/src/rain.ts",
        "packages/kliva/src",
      ]).join("\n"),
    });
    expect(checkSunsets(repo, { today: "2026-06-01" }).findings).toEqual([]);
    expect(sunsetOwnershipWaivers(repo)).toEqual([
      "packages/kliva/src",
      "packages/kliva/src/rain.ts",
    ]);

    const broken = makeRepo({
      "packages/x/src/y.ts": "",
      "apps/web/src/legacy.ts": "",
      "ops/sunsets.yaml": ownershipEntry("broken", "packages/x", [
        "packages/x/src/missing.ts",
        "apps/web/src/legacy.ts",
        "../outside.ts",
      ]).join("\n"),
    });
    const report = checkSunsets(broken, { today: "2026-06-01", file: "ops/sunsets.yaml" });
    expect(report.findings.map((finding) => [finding.kind, finding.detail])).toEqual([
      [
        "orphan",
        "ownership waiver at packages/x/src/missing.ts matches no tracked repository file",
      ],
      ["schema", "ownership waiver at apps/web/src/legacy.ts is not covered by this entry's paths"],
      ["schema", "ownership waiver at ../outside.ts must stay a repo-relative path"],
    ]);
    expect(activeSunsets(report)).toEqual([]);
    expect(sunsetOwnershipWaivers(broken, "ops/sunsets.yaml")).toEqual([
      "packages/x/src/missing.ts",
      "apps/web/src/legacy.ts",
    ]);
    expect(sunsetOwnershipWaivers(broken)).toEqual([]);
  });

  test("every lint reader throws on a ledger that is not YAML or fails the schema, and reads no ledger as none", () => {
    const unquoted = makeRepo({
      "src/a.ts": "",
      "sunsets.yaml": lintEntry("at-rule", "src/a.ts", [
        "{ rule: @nkzw/no-instanceof, path: src/a.ts }",
      ]).join("\n"),
    });
    expect(checkSunsets(unquoted, { today: "2026-06-01" }).findings[0]?.detail).toContain(
      "invalid YAML",
    );
    for (const read of [
      sunsetLintOverrides,
      sunsetImportWaivers,
      sunsetOwnershipWaivers,
      quarantinedPaths,
    ]) {
      expect(() => read(unquoted)).toThrow(
        /^sunsets\.yaml is invalid, so Starship cannot read its waivers: invalid YAML: .+ \(quote rule ids that start with @, such as "@nkzw\/no-instanceof"\)/,
      );
    }

    const quoted = makeRepo({
      "src/a.ts": "",
      "ops/sunsets.yaml": lintEntry("at-rule", "src/a.ts", [
        '{ rule: "@nkzw/no-instanceof", path: src/a.ts }',
      ]).join("\n"),
      "ops/empty.yaml": "",
    });
    expect(sunsetLintOverrides(quoted, "ops/sunsets.yaml")).toEqual([
      { files: ["src/a.ts", "src/a.ts/**"], rules: { "@nkzw/no-instanceof": "off" } },
    ]);
    expect(() => quarantinedPaths(quoted, "ops/empty.yaml")).toThrow(
      /^ops\/empty\.yaml is invalid/,
    );
    for (const read of [
      sunsetLintOverrides,
      sunsetImportWaivers,
      sunsetOwnershipWaivers,
      quarantinedPaths,
    ]) {
      expect(read(quoted)).toEqual([]);
    }
  });

  test("rejects truncated zero-byte ledger and excess unknown properties", () => {
    const truncated = makeRepo({ "sunsets.yaml": "" });
    expect(checkSunsets(truncated, { today: "2026-06-01" }).findings[0]?.kind).toBe("schema");

    const typo = makeRepo({
      "src/hack.ts": "",
      "sunsets.yaml": [
        "- id: typo-field",
        "  paths: [src/hack.ts]",
        "  reason: Typo in field name.",
        "  trigger: { kind: state, check: Ready }",
        '  expiry: "2027-01-01"',
        "  remove: Delete.",
        "  owner: alice",
      ].join("\n"),
    });

    const report = checkSunsets(typo, { today: "2026-06-01" });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.level).toBe("fail");
    expect(report.findings[0]?.kind).toBe("schema");
  });

  test("rejects missing paths, bare directories, and node_modules matches", () => {
    const repo = makeRepo({
      "node_modules/pkg/index.ts": "export const y = 1;\n",
      "sunsets.yaml": [
        "- id: bare-dot",
        "  paths: ['.']",
        "  reason: Should not match a directory.",
        "  trigger: { kind: state, check: Done }",
        '  expires: "2027-01-01"',
        "  remove: Delete.",
        "  owner: alice",
        "- id: node-mod-only",
        "  paths: ['**/index.ts']",
        "  reason: Must not match node_modules.",
        "  trigger: { kind: state, check: Done }",
        '  expires: "2027-01-01"',
        "  remove: Delete.",
        "  owner: alice",
      ].join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.findings.map((finding) => [finding.id, finding.kind])).toEqual([
      ["bare-dot", "orphan"],
      ["node-mod-only", "orphan"],
    ]);
  });

  test("accepts a directory path, which covers every file under it", () => {
    const repo = makeRepo({
      "src/retired/a.ts": "export const a = 1;\n",
      "sunsets.yaml": [
        "- id: retired-dir",
        "  paths: [src/retired, src/retired/]",
        "  reason: Whole folder is temporary.",
        "  trigger: { kind: state, check: Done }",
        '  expires: "2027-01-01"',
        "  quarantine: true",
        "  remove: Delete src/retired.",
        "  owner: alice",
      ].join("\n"),
    });

    expect(checkSunsets(repo, { today: "2026-06-01" }).findings).toEqual([]);
    expect(quarantinedPaths(repo)).toEqual(["src/retired", "src/retired/"]);
  });

  test("enforces required expires on state/command in schema and rejects impossible calendar dates", () => {
    const missingExpiry = makeRepo({
      "src/a.ts": "",
      "sunsets.yaml": [
        "- id: missing-expiry",
        "  paths: [src/a.ts]",
        "  reason: Needs expiry.",
        "  trigger: { kind: state, check: Ready }",
        "  remove: Delete.",
        "  owner: alice",
      ].join("\n"),
    });
    expect(checkSunsets(missingExpiry, { today: "2026-06-01" }).findings[0]?.kind).toBe("schema");

    const badDate = makeRepo({
      "src/b.ts": "",
      "sunsets.yaml": [
        "- id: bad-date",
        "  paths: [src/b.ts]",
        "  reason: Impossible date.",
        "  trigger: { kind: command, run: 'false' }",
        '  expires: "2026-02-30"',
        "  remove: Delete.",
        "  owner: alice",
      ].join("\n"),
    });
    expect(
      checkSunsets(badDate, { today: "2026-06-01" }).findings.map((f) => [f.id, f.kind]),
    ).toEqual([["bad-date", "schema"]]);
  });

  test("validates semver package resolution and range syntax, and resolves node_modules versions", () => {
    const repo = makeRepo({
      "package.json": JSON.stringify({ packageManager: "bun@1.4.4" }),
      "node_modules/cool-lib/package.json": JSON.stringify({ version: "2.1.0" }),
      "src/a.ts": "",
      "sunsets.yaml": [
        "- id: bad-range",
        "  paths: [src/a.ts]",
        "  reason: Typo in range.",
        "  trigger: { kind: semver, package: bun, condition: not-a-range }",
        "  remove: Delete.",
        "  owner: alice",
        "- id: unknown-pkg",
        "  paths: [src/a.ts]",
        "  reason: Missing package.",
        "  trigger: { kind: semver, package: does-not-exist, condition: '>=1.0.0' }",
        "  remove: Delete.",
        "  owner: alice",
        "- id: satisfied-installed",
        "  paths: [src/a.ts]",
        "  reason: Waiting for cool-lib 2.0.",
        "  trigger: { kind: semver, package: cool-lib, condition: '>=2.0.0' }",
        "  remove: Delete src/a.ts.",
        "  owner: bob",
      ].join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.findings.map((f) => [f.id, f.level, f.kind])).toEqual([
      ["bad-range", "fail", "schema"],
      ["unknown-pkg", "fail", "schema"],
      ["satisfied-installed", "fail", "semver"],
    ]);
  });

  test("resolves a package only workspaces pin or install, and triggers once every workspace's version satisfies", () => {
    const repo = makeRepo({
      "package.json": JSON.stringify({ workspaces: ["packages/*", "!packages/ignored"] }),
      "packages/a/package.json": JSON.stringify({
        dependencies: { "young-lib": "0.0.5", "split-lib": "1.2.0" },
      }),
      "packages/b/package.json": JSON.stringify({
        devDependencies: { "linked-lib": "^1.0.0", "split-lib": "0.9.0" },
      }),
      "packages/b/node_modules/linked-lib/package.json": JSON.stringify({ version: "1.1.0" }),
      "packages/ignored/package.json": JSON.stringify({ dependencies: { "hidden-lib": "2.0.0" } }),
      "src/a.ts": "",
      "sunsets.yaml": [
        "- id: young",
        "  paths: [src/a.ts]",
        "  reason: Waiting for young-lib 1.0.",
        "  trigger: { kind: semver, package: young-lib, condition: '>=1.0.0' }",
        "  remove: Delete.",
        "  owner: alice",
        "- id: linked",
        "  paths: [src/a.ts]",
        "  reason: Waiting for linked-lib 1.0.",
        "  trigger: { kind: semver, package: linked-lib, condition: '>=1.0.0' }",
        "  remove: Delete.",
        "  owner: alice",
        "- id: split",
        "  paths: [src/a.ts]",
        "  reason: Waiting for split-lib 1.0 everywhere.",
        "  trigger: { kind: semver, package: split-lib, condition: '>=1.0.0' }",
        "  remove: Delete.",
        "  owner: alice",
        "- id: hidden",
        "  paths: [src/a.ts]",
        "  reason: Only an excluded directory pins it.",
        "  trigger: { kind: semver, package: hidden-lib, condition: '>=1.0.0' }",
        "  remove: Delete.",
        "  owner: alice",
      ].join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.findings.map((f) => [f.id, f.level, f.kind, f.detail])).toEqual([
      [
        "linked",
        "fail",
        "semver",
        "retirement trigger satisfied: linked-lib@1.1.0 satisfies >=1.0.0",
      ],
      [
        "hidden",
        "fail",
        "schema",
        'cannot resolve exact installed version for package "hidden-lib"',
      ],
    ]);

    writeFileSync(
      join(repo, "packages/b/package.json"),
      JSON.stringify({ devDependencies: { "split-lib": "1.0.0" } }),
    );
    expect(
      checkSunsets(repo, { today: "2026-06-01" })
        .findings.filter((f) => f.id === "split")
        .map((f) => f.detail),
    ).toEqual([
      "retirement trigger satisfied: split-lib@1.0.0, split-lib@1.2.0 all satisfy >=1.0.0",
    ]);
  });

  test("distinguishes exit 0 (triggered), exit 1 (pending), and execution errors (fail)", () => {
    const repo = makeRepo({
      "src/cmd.ts": "",
      "sunsets.yaml": [
        "- id: cmd-ready",
        "  paths: [src/cmd.ts]",
        "  reason: Ready.",
        "  trigger: { kind: command, run: 'exit 0' }",
        '  expires: "2027-01-01"',
        "  remove: Delete.",
        "  owner: alice",
        "- id: cmd-pending",
        "  paths: [src/cmd.ts]",
        "  reason: Pending.",
        "  trigger: { kind: command, run: 'exit 1' }",
        '  expires: "2027-01-01"',
        "  remove: Delete.",
        "  owner: alice",
        "- id: cmd-broken",
        "  paths: [src/cmd.ts]",
        "  reason: Broken binary.",
        "  trigger: { kind: command, run: 'definitely-not-a-real-binary-xyz' }",
        '  expires: "2027-01-01"',
        "  remove: Delete.",
        "  owner: alice",
      ].join("\n"),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(report.findings.map((f) => [f.id, f.level, f.kind])).toEqual([
      ["cmd-ready", "fail", "command"],
      ["cmd-broken", "fail", "command-error"],
    ]);

    const skipped = checkSunsets(repo, { today: "2026-06-01", runCommands: false });
    expect(skipped.findings).toEqual([]);
  });

  test("downgrades due/expired sunsets to warn when warnDue is true while keeping schema errors failing", () => {
    const repo = makeRepo({
      "src/bypass.ts": "",
      "sunsets.yaml": [
        "- id: temp-bypass",
        "  paths: [src/bypass.ts]",
        "  reason: Temporary allowlist.",
        "  trigger: { kind: state, check: Ready }",
        '  expires: "2026-06-01"',
        "  remove: Delete bypass.",
        "  owner: bob",
      ].join("\n"),
    });

    const pr = checkSunsets(repo, { today: "2026-06-01" });
    expect(pr.findings[0]?.level).toBe("fail");

    const mainDeploy = checkSunsets(repo, { today: "2026-06-01", warnDue: true });
    expect(mainDeploy.findings[0]?.level).toBe("warn");
  });
});
