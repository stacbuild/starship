import { Array, Record, Result, Schema } from "effect";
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
import type { SunsetFinding } from "./index.ts";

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
  for (const [rel, content] of Record.toEntries(files)) {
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
    ...Array.map(waivers, (waiver) => `    - ${waiver}`),
  ];
}

const ledgerOf = (
  paths: ReadonlyArray<string>,
  rulesAt: (index: number) => ReadonlyArray<string>,
): string =>
  Array.join(
    lintEntry(
      "legacy",
      "src",
      Array.flatMap(paths, (path, index) =>
        Array.map(rulesAt(index), (rule) => `{ rule: ${rule}, path: ${path} }`),
      ),
    ),
    "\n",
  );

const sources = (paths: ReadonlyArray<string>): Record<string, string> =>
  Record.fromEntries(Array.map(paths, (path) => [path, ""] as const));

const ordersRepo = (rule: string, path: string): string =>
  makeRepo({
    "contexts/orders/package.json": "{}",
    "sunsets.yaml": Array.join(
      lintEntry("contexts", "contexts/orders", [`{ rule: ${rule}, path: ${path} }`]),
      "\n",
    ),
  });

const ordersFindings = (rule: string, path: string) =>
  checkSunsets(ordersRepo(rule, path), { today: "2026-06-01" }).findings;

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
    ...Array.map(waivers, (path) => `    - { path: ${path} }`),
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

type MovedEntry = {
  readonly paths: string;
  readonly expires?: string;
  readonly trigger?: string;
  readonly lintPaths?: ReadonlyArray<string>;
};

const LIVE = "packages/billing/src/live.ts";
const MOVED = "packages/billing/src/moved.ts";
const MANIFEST = "packages/billing/package.json";
const GONE_MANIFEST = "packages/gone/package.json";

const movedRepo = ({
  paths,
  expires = "2026-07-01",
  trigger = "{ kind: state, check: Billing split }",
  lintPaths = [LIVE, MOVED],
}: MovedEntry): string =>
  makeRepo({
    [LIVE]: "",
    [MANIFEST]: "{}",
    "apps/web/src/legacy.ts": "",
    "sunsets.yaml": Array.join(
      [
        "- id: billing",
        `  paths: [${paths}]`,
        "  reason: Billing predates the rules.",
        `  trigger: ${trigger}`,
        `  expires: "${expires}"`,
        "  remove: Split billing.",
        "  owner: alice",
        "  quarantine: true",
        "  waiveLint:",
        ...Array.map(lintPaths, (path) => `    - { rule: no-console, path: ${path} }`),
        "  waiveOwnership:",
        ...Array.map(lintPaths, (path) => `    - { path: ${path} }`),
        "  waiveImports:",
        `    - { manifest: ${MANIFEST}, specifier: "@x/api/client" }`,
        `    - { manifest: ${GONE_MANIFEST}, specifier: "@x/api/client" }`,
        "  waiveDagEdges:",
        `    - { manifest: ${MANIFEST}, dependency: "@x/api", field: dependencies }`,
        `    - { manifest: ${GONE_MANIFEST}, dependency: "@x/api", field: dependencies }`,
      ],
      "\n",
    ),
  });

const ALL_PATHS = Array.join([LIVE, MOVED, MANIFEST, GONE_MANIFEST], ", ");

const NO_WAIVERS = {
  quarantinedPaths: [],
  imports: [],
  dagEdges: [],
  lintOverrides: [],
  ownershipPaths: [],
};

const LIVE_WAIVERS = {
  quarantinedPaths: [LIVE, MANIFEST],
  imports: [{ sunset: "billing", manifest: MANIFEST, specifier: "@x/api/client" }],
  dagEdges: [
    { sunset: "billing", manifest: MANIFEST, dependency: "@x/api", field: "dependencies" },
  ],
  lintOverrides: [{ files: [LIVE, `${LIVE}/**`], rules: { "no-console": "off" } }],
  ownershipPaths: [LIVE],
} as const;

const STALE_DETAILS = [
  `lint waiver no-console at ${MOVED} matches no tracked repository file`,
  `ownership waiver at ${MOVED} matches no tracked repository file`,
  `path matches no tracked repository file (${MOVED})`,
  `path matches no tracked repository file (${GONE_MANIFEST})`,
];

describe("a sunset with a stale path", () => {
  test("fails on each stale path and keeps every waiver at a live path, in the report and in every reader", () => {
    const repo = movedRepo({ paths: ALL_PATHS });
    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(
      Array.map(report.findings, ({ level, kind, detail }) => `${level} ${kind} ${detail}`),
    ).toEqual(Array.map(STALE_DETAILS, (detail) => `fail orphan ${detail}`));
    expect(report.waivers).toEqual(LIVE_WAIVERS);
    expect(activeSunsets(report)).toEqual(report.active);
    expect(Array.map(report.active, ({ id, paths }) => [id, paths])).toEqual([
      ["billing", [LIVE, MANIFEST]],
    ]);
    expect(quarantinedPaths(repo)).toEqual(LIVE_WAIVERS.quarantinedPaths);
    expect(sunsetImportWaivers(repo)).toEqual(LIVE_WAIVERS.imports);
    expect(sunsetLintOverrides(repo)).toEqual([{ files: [LIVE], rules: { "no-console": "off" } }]);
    expect(sunsetOwnershipWaivers(repo)).toEqual(LIVE_WAIVERS.ownershipPaths);
  });

  test("waives nothing when every path is stale", () => {
    const repo = makeRepo({
      [LIVE]: "",
      "sunsets.yaml": Array.join(
        [
          ...lintEntry("moved", MOVED, [`{ rule: no-console, path: ${MOVED} }`]),
          "  quarantine: true",
          ...ownershipEntry("moved-owner", MOVED, [MOVED]),
          ...waiverEntry("gone", "packages/gone", GONE_MANIFEST, "2026-07-01"),
        ],
        "\n",
      ),
    });
    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, ({ id, level, kind }) => [id, level, kind])).toEqual([
      ["moved", "fail", "orphan"],
      ["moved", "fail", "orphan"],
      ["moved-owner", "fail", "orphan"],
      ["moved-owner", "fail", "orphan"],
      ["gone", "fail", "orphan"],
    ]);
    expect(report.active).toEqual([]);
    expect(report.waivers).toEqual(NO_WAIVERS);
    expect(quarantinedPaths(repo)).toEqual([]);
    expect(sunsetImportWaivers(repo)).toEqual([]);
    expect(sunsetLintOverrides(repo)).toEqual([]);
    expect(sunsetOwnershipWaivers(repo)).toEqual([]);
  });

  test("revokes every waiver when the entry is also expired, due, broken, or invalid", () => {
    const failures: ReadonlyArray<readonly [SunsetFinding["kind"], MovedEntry]> = [
      ["expired", { paths: ALL_PATHS, expires: "2026-06-01" }],
      ["schema", { paths: ALL_PATHS, expires: "2026-02-30" }],
      ["schema", { paths: ALL_PATHS, lintPaths: [LIVE, "apps/web/src/legacy.ts"] }],
      ["command", { paths: ALL_PATHS, trigger: "{ kind: command, run: 'exit 0' }" }],
      ["command-error", { paths: ALL_PATHS, trigger: "{ kind: command, run: 'exit 3' }" }],
      [
        "schema",
        {
          paths: ALL_PATHS,
          trigger: "{ kind: semver, package: does-not-exist, condition: '>=1.0.0' }",
        },
      ],
    ];
    for (const [kind, entry] of failures) {
      const report = checkSunsets(movedRepo(entry), { today: "2026-06-01" });
      const kinds = Array.map(report.findings, (finding) => finding.kind);
      expect(kinds).toContain("orphan");
      expect(kinds).toContain(kind);
      expect(report.active).toEqual([]);
      expect(report.waivers).toEqual(NO_WAIVERS);
    }

    const due = movedRepo({
      paths: ALL_PATHS,
      trigger: "{ kind: semver, package: cool-lib, condition: '>=2.0.0' }",
    });
    writeFileSync(join(due, "package.json"), '{ "dependencies": { "cool-lib": "2.1.0" } }');
    const report = checkSunsets(due, { today: "2026-06-01" });
    expect(Array.map(report.findings, (finding) => finding.kind)).toContain("semver");
    expect(report.waivers).toEqual(NO_WAIVERS);
  });

  test("keeps the live waivers of an expired entry when due entries only warn, and still fails the stale path", () => {
    const repo = movedRepo({ paths: ALL_PATHS, expires: "2026-06-01" });
    const report = checkSunsets(repo, { today: "2026-06-01", warnDue: true });
    expect(Array.map(report.findings, ({ level, kind }) => `${level} ${kind}`)).toEqual([
      ...Array.map(STALE_DETAILS, () => "fail orphan"),
      "warn expired",
    ]);
    expect(report.waivers).toEqual(LIVE_WAIVERS);
  });
});

describe("@stacbuild/starship/sunset", () => {
  test("committed sunsets.schema.json matches sunsetsJsonSchema() byte-for-byte", () => {
    const expected = `${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(sunsetsJsonSchema()))}\n`;
    const actual = readFileSync(SCHEMA_FILE, "utf8");
    expect(actual).toBe(expected);
  });

  test("accepts explicit empty array and valid entries including brace globs", () => {
    const emptyRepo = makeRepo({ "sunsets.yaml": "[]\n" });
    expect(checkSunsets(emptyRepo, { today: "2026-06-01" }).findings).toEqual([]);

    const repo = makeRepo({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          packageManager: "bun@1.4.4",
        }),
      ),
      "src/hack.ts": "export const x = 1;\n",
      "src/hack.json": "{}\n",
      "sunsets.yaml": Array.join(
        [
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
        ],
        "\n",
      ),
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
      "sunsets.yaml": Array.join(
        [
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
        ],
        "\n",
      ),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, (finding) => `${finding.id} ${finding.kind}`)).toEqual([
      "uncovered schema",
      "expired expired",
    ]);
    expect(report.findings[0]?.detail).toBe(
      "waiver manifest apps/worker/package.json is not covered by this entry's paths",
    );
    expect(Array.map(activeSunsets(report), (sunset) => sunset.id)).toEqual([
      "covered",
      "by-directory",
    ]);
    expect(
      Array.map(
        activeSunsets(checkSunsets(repo, { today: "2026-06-01", warnDue: true })),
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
      "ops/sunsets.yaml": Array.join(
        [
          ...waiverEntry(
            "covered",
            "apps/worker/package.json",
            "apps/worker/package.json",
            "2026-07-01",
          ),
          ...lintEntry("legacy", "src/legacy.ts", ["{ rule: no-console, path: src/legacy.ts }"]),
          "  quarantine: true",
        ],
        "\n",
      ),
    });
    const file = "ops/sunsets.yaml";

    expect(checkSunsets(repo, { today: "2026-06-01", file }).count).toBe(2);
    expect(sunsetImportWaivers(repo, file)).toEqual([
      { sunset: "covered", manifest: "apps/worker/package.json", specifier: "@x/api/client" },
    ]);
    expect(sunsetLintOverrides(repo, file)).toEqual([
      { files: ["src/legacy.ts"], rules: { "no-console": "off" } },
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

  test("turns lint waivers into one Oxlint override per rule set, with a file alone and a directory or glob beside its /**", () => {
    const repo = makeRepo({
      "apps/web/src/legacy.ts": "",
      "apps/web/src/view.tsx": "",
      "apps/web/src/old/a.ts": "",
      "apps/web/src/c.ts": "",
      "sunsets.yaml": Array.join(
        [
          ...lintEntry("web-legacy", "apps/web/src", [
            "{ rule: starship/no-ambient-env, path: apps/web/src/legacy.ts }",
            "{ rule: no-console, path: ./apps/web/src/old/ }",
            "{ rule: no-console, path: apps/web/src/c.ts }",
            "{ rule: no-console, path: apps/web/src/*.tsx }",
            "{ rule: starship/external-imports, path: apps/web/src/legacy.ts }",
          ]),
          ...lintEntry("web-tests", "apps/web/src/legacy.ts", [
            "{ rule: bun:test/expect-expect, path: apps/web/src/legacy.ts }",
          ]),
        ],
        "\n",
      ),
    });

    expect(checkSunsets(repo, { today: "2026-06-01" }).findings).toEqual([]);
    expect(sunsetLintOverrides(repo)).toEqual([
      {
        files: ["apps/web/src/legacy.ts"],
        rules: {
          "bun:test/expect-expect": "off",
          "starship/external-imports": "off",
          "starship/no-ambient-env": "off",
        },
      },
      {
        files: [
          "apps/web/src/*.tsx",
          "apps/web/src/*.tsx/**",
          "apps/web/src/c.ts",
          "apps/web/src/old",
          "apps/web/src/old/**",
        ],
        rules: { "no-console": "off" },
      },
    ]);
    expect(sunsetLintOverrides(makeRepo({ "sunsets.yaml": "[]\n" }))).toEqual([]);
  });

  test("writes at most one override per waived rule for files with distinct rule subsets, and one when every file waives the same rules", () => {
    const rules = ["no-alert", "no-console", "no-debugger", "no-empty", "no-var"];
    const files = Array.makeBy(62, (index) => `src/f${index}.ts`);
    const subsetOf = (index: number): ReadonlyArray<string> =>
      Array.filter(rules, (_, bit) => (((index % 31) + 1) & (1 << bit)) !== 0);

    const mixed = sunsetLintOverrides(
      makeRepo({ ...sources(files), "sunsets.yaml": ledgerOf(files, subsetOf) }),
    );
    expect(mixed).toHaveLength(rules.length);
    expect(
      Array.map(files, (file) =>
        Array.flatMap(mixed, (override) =>
          override.files.includes(file) ? Record.keys(override.rules) : [],
        ),
      ),
    ).toEqual(Array.map(files, (_, index) => [...subsetOf(index)]));

    const many = Array.makeBy(500, (index) => `src/g${index}.ts`);
    const same = sunsetLintOverrides(
      makeRepo({ ...sources(many), "sunsets.yaml": ledgerOf(many, () => rules) }),
    );
    expect(same).toHaveLength(1);
    expect(same[0]?.files).toHaveLength(500);
    expect(Record.keys(same[0]?.rules ?? {})).toEqual(rules);
  });

  test("lets a starship/context waiver name the GLOSSARY.md a package does not have yet, and no other missing file", () => {
    const glossary = "contexts/orders/GLOSSARY.md";
    expect(ordersFindings("starship/context", glossary)).toEqual([]);
    expect(ordersFindings("starship/context", "contexts/orders/README.md")).toHaveLength(1);
    expect(ordersFindings("starship/context", "contexts/orders/src/GLOSSARY.md")).toHaveLength(1);
    expect(ordersFindings("starship/allowed-markdown", glossary)).toHaveLength(1);
  });

  test("reads the part of a path that exists on disk literally, in every path field, and escapes it for Oxlint", () => {
    const page = "app/(shop)/[...slug]/page.ts";
    const repo = makeRepo({
      [page]: "",
      "app/{b}/x.ts": "",
      "app/u/page.ts": "",
      "sunsets.yaml": Array.join(
        [
          ...lintEntry("pages", '"app/(shop)/[...slug]", "app/{b}"', [
            `{ rule: no-console, path: "${page}" }`,
            '{ rule: no-console, path: "app/(shop)/[...slug]/" }',
            '{ rule: no-console, path: "app/{b}/*.ts" }',
          ]),
          ...ownershipEntry("owned", '"app/(shop)/[...slug]/**"', [`"${page}"`]),
          ...lintEntry("gone", '"app/[gone]/page.ts"', [
            '{ rule: no-console, path: "app/[gone]/page.ts" }',
          ]),
        ],
        "\n",
      ),
    });
    expect(
      Array.map(checkSunsets(repo, { today: "2026-06-01" }).findings, ({ id, kind, detail }) => [
        id,
        kind,
        detail,
      ]),
    ).toEqual([
      [
        "gone",
        "orphan",
        "lint waiver no-console at app/[gone]/page.ts matches no tracked repository file",
      ],
      ["gone", "orphan", "path matches no tracked repository file (app/[gone]/page.ts)"],
    ]);
    const raw = globalThis.String.raw;
    expect(sunsetLintOverrides(repo)[0]?.files).toEqual([
      raw`app/\(shop\)/\[...slug\]`,
      raw`app/\(shop\)/\[...slug\]/**`,
      raw`app/\(shop\)/\[...slug\]/page.ts`,
      raw`app/\{b\}/*.ts`,
      raw`app/\{b\}/*.ts/**`,
    ]);
  });

  test("fails lint waivers whose path matches no file, falls outside the entry's paths, or leaves the repository, and rule names that are not rule names", () => {
    const repo = makeRepo({
      "packages/x/src/y.ts": "",
      "apps/web/src/legacy.ts": "",
      "sunsets.yaml": Array.join(
        lintEntry("broken", "packages/x", [
          "{ rule: no-console, path: packages/x/src/missing.ts }",
          "{ rule: no-console, path: apps/web/src/legacy.ts }",
          "{ rule: no-console, path: ../outside.ts }",
        ]),
        "\n",
      ),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, (finding) => [finding.kind, finding.detail])).toEqual([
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
      "sunsets.yaml": Array.join(
        lintEntry("bad-rule", "src/a.ts", ['{ rule: "No Console", path: src/a.ts }']),
        "\n",
      ),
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
      "sunsets.yaml": Array.join(
        ownershipEntry("kliva-staging", "packages/kliva", [
          "./packages/kliva/src/",
          "packages/kliva/src/rain.ts",
          "packages/kliva/src",
        ]),
        "\n",
      ),
    });
    expect(checkSunsets(repo, { today: "2026-06-01" }).findings).toEqual([]);
    expect(sunsetOwnershipWaivers(repo)).toEqual([
      "packages/kliva/src",
      "packages/kliva/src/rain.ts",
    ]);

    const broken = makeRepo({
      "packages/x/src/y.ts": "",
      "apps/web/src/legacy.ts": "",
      "ops/sunsets.yaml": Array.join(
        ownershipEntry("broken", "packages/x", [
          "packages/x/src/missing.ts",
          "apps/web/src/legacy.ts",
          "../outside.ts",
        ]),
        "\n",
      ),
    });
    const report = checkSunsets(broken, { today: "2026-06-01", file: "ops/sunsets.yaml" });
    expect(Array.map(report.findings, (finding) => [finding.kind, finding.detail])).toEqual([
      [
        "orphan",
        "ownership waiver at packages/x/src/missing.ts matches no tracked repository file",
      ],
      ["schema", "ownership waiver at apps/web/src/legacy.ts is not covered by this entry's paths"],
      ["schema", "ownership waiver at ../outside.ts must stay a repo-relative path"],
    ]);
    expect(activeSunsets(report)).toEqual([]);
    expect(sunsetOwnershipWaivers(broken, "ops/sunsets.yaml")).toEqual(["apps/web/src/legacy.ts"]);
    expect(sunsetOwnershipWaivers(broken)).toEqual([]);
  });

  test("every lint reader throws on a ledger that is not YAML or fails the schema, and reads no ledger as none", () => {
    const unquoted = makeRepo({
      "src/a.ts": "",
      "sunsets.yaml": Array.join(
        lintEntry("at-rule", "src/a.ts", ["{ rule: @nkzw/no-instanceof, path: src/a.ts }"]),
        "\n",
      ),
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
      "ops/sunsets.yaml": Array.join(
        lintEntry("at-rule", "src/a.ts", ['{ rule: "@nkzw/no-instanceof", path: src/a.ts }']),
        "\n",
      ),
      "ops/empty.yaml": "",
    });
    expect(sunsetLintOverrides(quoted, "ops/sunsets.yaml")).toEqual([
      { files: ["src/a.ts"], rules: { "@nkzw/no-instanceof": "off" } },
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
      "sunsets.yaml": Array.join(
        [
          "- id: typo-field",
          "  paths: [src/hack.ts]",
          "  reason: Typo in field name.",
          "  trigger: { kind: state, check: Ready }",
          '  expiry: "2027-01-01"',
          "  remove: Delete.",
          "  owner: alice",
        ],
        "\n",
      ),
    });

    const report = checkSunsets(typo, { today: "2026-06-01" });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.level).toBe("fail");
    expect(report.findings[0]?.kind).toBe("schema");
  });

  test("rejects missing paths, bare directories, and node_modules matches", () => {
    const repo = makeRepo({
      "node_modules/pkg/index.ts": "export const y = 1;\n",
      "sunsets.yaml": Array.join(
        [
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
        ],
        "\n",
      ),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, (finding) => [finding.id, finding.kind])).toEqual([
      ["bare-dot", "orphan"],
      ["node-mod-only", "orphan"],
    ]);
  });

  test("accepts a directory path, which covers every file under it", () => {
    const repo = makeRepo({
      "src/retired/a.ts": "export const a = 1;\n",
      "sunsets.yaml": Array.join(
        [
          "- id: retired-dir",
          "  paths: [src/retired, src/retired/]",
          "  reason: Whole folder is temporary.",
          "  trigger: { kind: state, check: Done }",
          '  expires: "2027-01-01"',
          "  quarantine: true",
          "  remove: Delete src/retired.",
          "  owner: alice",
        ],
        "\n",
      ),
    });

    expect(checkSunsets(repo, { today: "2026-06-01" }).findings).toEqual([]);
    expect(quarantinedPaths(repo)).toEqual(["src/retired", "src/retired/"]);
  });

  test("enforces required expires on state/command in schema and rejects impossible calendar dates", () => {
    const missingExpiry = makeRepo({
      "src/a.ts": "",
      "sunsets.yaml": Array.join(
        [
          "- id: missing-expiry",
          "  paths: [src/a.ts]",
          "  reason: Needs expiry.",
          "  trigger: { kind: state, check: Ready }",
          "  remove: Delete.",
          "  owner: alice",
        ],
        "\n",
      ),
    });
    expect(checkSunsets(missingExpiry, { today: "2026-06-01" }).findings[0]?.kind).toBe("schema");

    const badDate = makeRepo({
      "src/b.ts": "",
      "sunsets.yaml": Array.join(
        [
          "- id: bad-date",
          "  paths: [src/b.ts]",
          "  reason: Impossible date.",
          "  trigger: { kind: command, run: 'false' }",
          '  expires: "2026-02-30"',
          "  remove: Delete.",
          "  owner: alice",
        ],
        "\n",
      ),
    });
    expect(
      Array.map(checkSunsets(badDate, { today: "2026-06-01" }).findings, (f) => [f.id, f.kind]),
    ).toEqual([["bad-date", "schema"]]);
  });

  test("validates semver package resolution and range syntax, and resolves node_modules versions", () => {
    const repo = makeRepo({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          packageManager: "bun@1.4.4",
        }),
      ),
      "node_modules/cool-lib/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ version: "2.1.0" }),
      ),
      "src/a.ts": "",
      "sunsets.yaml": Array.join(
        [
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
        ],
        "\n",
      ),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, (f) => [f.id, f.level, f.kind])).toEqual([
      ["bad-range", "fail", "schema"],
      ["unknown-pkg", "fail", "schema"],
      ["satisfied-installed", "fail", "semver"],
    ]);
  });

  test("resolves a package only workspaces pin or install, and triggers once every workspace's version satisfies", () => {
    const repo = makeRepo({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          workspaces: ["packages/*", "!packages/ignored"],
        }),
      ),
      "packages/a/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          dependencies: { "young-lib": "0.0.5", "split-lib": "1.2.0" },
        }),
      ),
      "packages/b/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          devDependencies: { "linked-lib": "^1.0.0", "split-lib": "0.9.0" },
        }),
      ),
      "packages/b/node_modules/linked-lib/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ version: "1.1.0" }),
      ),
      "packages/ignored/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          dependencies: { "hidden-lib": "2.0.0" },
        }),
      ),
      "src/a.ts": "",
      "sunsets.yaml": Array.join(
        [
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
        ],
        "\n",
      ),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, (f) => [f.id, f.level, f.kind, f.detail])).toEqual([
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
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          devDependencies: { "split-lib": "1.0.0" },
        }),
      ),
    );
    expect(
      Array.map(
        Array.filter(checkSunsets(repo, { today: "2026-06-01" }).findings, (f) => f.id === "split"),
        (f) => f.detail,
      ),
    ).toEqual([
      "retirement trigger satisfied: split-lib@1.0.0, split-lib@1.2.0 all satisfy >=1.0.0",
    ]);
  });

  test("distinguishes exit 0 (triggered), exit 1 (pending), and execution errors (fail)", () => {
    const repo = makeRepo({
      "src/cmd.ts": "",
      "sunsets.yaml": Array.join(
        [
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
        ],
        "\n",
      ),
    });

    const report = checkSunsets(repo, { today: "2026-06-01" });
    expect(Array.map(report.findings, (f) => [f.id, f.level, f.kind])).toEqual([
      ["cmd-ready", "fail", "command"],
      ["cmd-broken", "fail", "command-error"],
    ]);

    const skipped = checkSunsets(repo, { today: "2026-06-01", runCommands: false });
    expect(skipped.findings).toEqual([]);
  });

  test("downgrades due/expired sunsets to warn when warnDue is true while keeping schema errors failing", () => {
    const repo = makeRepo({
      "src/bypass.ts": "",
      "sunsets.yaml": Array.join(
        [
          "- id: temp-bypass",
          "  paths: [src/bypass.ts]",
          "  reason: Temporary allowlist.",
          "  trigger: { kind: state, check: Ready }",
          '  expires: "2026-06-01"',
          "  remove: Delete bypass.",
          "  owner: bob",
        ],
        "\n",
      ),
    });

    const pr = checkSunsets(repo, { today: "2026-06-01" });
    expect(pr.findings[0]?.level).toBe("fail");

    const mainDeploy = checkSunsets(repo, { today: "2026-06-01", warnDue: true });
    expect(mainDeploy.findings[0]?.level).toBe("warn");
  });
});
