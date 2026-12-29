import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Array, Order, Record, Result, Schema } from "effect";
import { loadStarshipConfig } from "../dag/index.ts";
import { LINT_FLAGS } from "../lint/runner.ts";
import { checkSunsets } from "../sunset/index.ts";
import { generateLintConfig } from "./lint-config.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const lines = (...text: ReadonlyArray<string>): string => Array.join([...text, ""], "\n");

function fixture(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-sunset-paths-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(dir, "node_modules/@stacbuild/starship"), "dir");
  const all = {
    "package.json": json({ name: "acme", private: true }),
    "tsconfig.json": json({
      compilerOptions: { strict: true, target: "es2024", module: "preserve", jsx: "react-jsx" },
    }),
    "starship.config.ts": lines(
      'import { Starship } from "@stacbuild/starship";',
      "export default Starship.define({",
      '  workspaces: { packages: { acme: { kind: "tooling" } } },',
      '  packs: [Starship.boundaries(), Starship.oxlint({ rules: { "no-debugger": "error" } }), Starship.sunsets()],',
      "});",
    ),
    "sunsets.yaml": "[]\n",
    ...files,
  };
  for (const [name, text] of Record.toEntries(all)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return dir;
}

type Entry = {
  readonly id: string;
  readonly path: string;
  readonly rules?: ReadonlyArray<string>;
  readonly quarantine?: boolean;
};

const ledger = (entries: ReadonlyArray<Entry>): string =>
  lines(
    ...Array.flatMap(entries, ({ id, path, rules = [], quarantine = false }) => [
      `- id: ${id}`,
      `  paths: ["${path}"]`,
      "  reason: The page moves next.",
      "  trigger: { kind: state, check: Moved }",
      '  expires: "2099-01-01"',
      "  remove: Move the page.",
      "  owner: alice",
      ...(quarantine ? ["  quarantine: true"] : []),
      ...(rules.length === 0 ? [] : ["  waiveLint:"]),
      ...Array.map(rules, (rule) => `    - { path: "${path}", rule: ${rule} }`),
    ]),
  );

const LintReport = Schema.fromJsonString(
  Schema.Struct({
    diagnostics: Schema.Array(Schema.Struct({ code: Schema.String, filename: Schema.String })),
  }),
);

type Linted = { readonly exitCode: number; readonly hits: ReadonlyArray<string> };

async function reportOf(command: ReadonlyArray<string>, cwd: string): Promise<Linted> {
  const child = Bun.spawn([process.execPath, ...command], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
  });
  const [report, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  const { diagnostics } = Schema.decodeResult(LintReport)(report).pipe(Result.getOrThrow);
  return {
    exitCode,
    hits: Array.sort(
      Array.map(diagnostics, ({ code, filename }) => `${code} ${filename}`),
      Order.String,
    ),
  };
}

const starshipLint = (cwd: string): Promise<Linted> =>
  reportOf([join(PACKAGE_ROOT, "src/cli/cli.ts"), "lint", "--format=json"], cwd);

const orphans = (dir: string) => checkSunsets(dir, { today: "2026-06-01" }).findings;

const OverridesOf = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      overrides: Schema.Array(
        Schema.StructWithRest(
          Schema.Struct({
            files: Schema.Array(Schema.String),
            rules: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
          }),
          [Schema.Record(Schema.String, Schema.Unknown)],
        ),
      ),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
);

function generated(dir: string) {
  const config = loadStarshipConfig(dir).pipe(Result.getOrThrow);
  const { configPath } = generateLintConfig(dir, config).pipe(Result.getOrThrow);
  return Schema.decodeResult(OverridesOf)(readFileSync(configPath, "utf8")).pipe(Result.getOrThrow);
}

const USER_PAGE = "src/app/users/[userId]/page.tsx";
const SLUG_PAGE = "src/app/(dashboard)/[...slug]/page.tsx";
const DECOY = "src/app/users/u/page.tsx";
const BAD = "debugger;\nexport const page = 1;\n";
const flagged = (file: string): string => `eslint(no-debugger) ${file}`;

describe("sunset paths with literal brackets", () => {
  test("fails starship lint on bracketed pages without a waiver, and passes them with zero sunset findings with one", async () => {
    const pages = { [USER_PAGE]: BAD, [SLUG_PAGE]: BAD };
    const bare = fixture(pages);
    const waived = fixture({
      ...pages,
      "sunsets.yaml": ledger([
        { id: "user-page", path: USER_PAGE, rules: ["no-debugger"] },
        { id: "slug-page", path: SLUG_PAGE, rules: ["no-debugger"] },
      ]),
    });
    expect(orphans(waived)).toEqual([]);
    const [before, after] = await Promise.all([starshipLint(bare), starshipLint(waived)]);
    expect(before).toEqual({ exitCode: 1, hits: [flagged(SLUG_PAGE), flagged(USER_PAGE)] });
    expect(after).toEqual({ exitCode: 0, hits: [] });
  });

  test("waives a bracketed directory and globs under one, and never the page a character class would match", async () => {
    const waivers = [
      "src/app/users/[userId]",
      "src/app/users/[userId]/**",
      "src/app/users/[userId]/*.tsx",
    ];
    const results = await Promise.all(
      Array.map(waivers, async (path) => {
        const dir = fixture({
          [USER_PAGE]: BAD,
          [DECOY]: BAD,
          "sunsets.yaml": ledger([{ id: "user-pages", path, rules: ["no-debugger"] }]),
        });
        return { path, findings: orphans(dir), ...(await starshipLint(dir)) };
      }),
    );
    expect(results).toEqual(
      Array.map(waivers, (path) => ({ path, findings: [], exitCode: 1, hits: [flagged(DECOY)] })),
    );
  });

  test("keeps a character class that names no path on disk a glob", async () => {
    const dir = fixture({
      "src/a.ts": BAD,
      "src/b.ts": BAD,
      "src/c.ts": BAD,
      "sunsets.yaml": ledger([{ id: "letters", path: "src/[ab].ts", rules: ["no-debugger"] }]),
    });
    expect(orphans(dir)).toEqual([]);
    expect(await starshipLint(dir)).toEqual({ exitCode: 1, hits: [flagged("src/c.ts")] });
  });

  test("blocks an import of a quarantined bracketed page, by file and by directory", async () => {
    const results = await Promise.all(
      Array.map([SLUG_PAGE, "src/app/(dashboard)/[...slug]"], async (path) => {
        const dir = fixture({
          [SLUG_PAGE]: "export const page = 1;\n",
          "src/entry.ts": 'export { page } from "./app/(dashboard)/[...slug]/page.tsx";\n',
          "sunsets.yaml": ledger([{ id: "slug-page", path, quarantine: true }]),
        });
        return { findings: orphans(dir), ...(await starshipLint(dir)) };
      }),
    );
    const blocked = {
      findings: [],
      exitCode: 1,
      hits: ["starship(no-quarantined-imports) src/entry.ts"],
    };
    expect(results).toEqual([blocked, blocked]);
  });
});

const waives = (index: number, bit: number): boolean => (((index % 31) + 1) & (1 << bit)) !== 0;

describe("sunset override grouping", () => {
  test("suppresses exactly the rules each of 60 files waives, with one override per rule at most", async () => {
    const statements = {
      "no-debugger": "debugger;",
      "no-var": "var a = 1;",
      "no-empty": "if (globalThis) {}",
      "no-alert": 'alert("x");',
      "no-console": 'console.log("x");',
    };
    const rules = Record.keys(statements);
    const files = Array.makeBy(60, (index) => `src/legacy/f${index}.ts`);
    const source = `${Array.join(Record.values(statements), "\n")}\nexport {};\n`;
    const dir = fixture({
      "starship.config.ts": lines(
        'import { Starship } from "@stacbuild/starship";',
        "export default Starship.define({",
        '  workspaces: { packages: { acme: { kind: "tooling" } } },',
        `  packs: [Starship.boundaries(), Starship.oxlint({ rules: ${json(Record.fromEntries(Array.map(rules, (rule) => [rule, "error"] as const)))} }), Starship.sunsets()],`,
        "});",
      ),
      ...Record.fromEntries(
        Array.map([...files, "src/kept.ts"], (file) => [file, source] as const),
      ),
      "sunsets.yaml": ledger(
        Array.map(files, (path, index) => ({
          id: `legacy-${index}`,
          path,
          rules: Array.filter(rules, (_, bit) => waives(index, bit)),
        })),
      ),
    });
    const waiving = Array.filter(generated(dir).overrides, ({ rules: off }) =>
      Array.some(rules, (rule) => off?.[rule] === "off"),
    );
    expect(waiving).toHaveLength(rules.length);
    const expected = [
      ...Array.flatMap(files, (file, index) =>
        Array.flatMap(rules, (rule, bit) =>
          waives(index, bit) ? [] : [`eslint(${rule}) ${file}`],
        ),
      ),
      ...Array.map(rules, (rule) => `eslint(${rule}) src/kept.ts`),
    ];
    expect(await starshipLint(dir)).toEqual({
      exitCode: 1,
      hits: Array.sort(expected, Order.String),
    });
  });

  test("collapses 520 entries that waive one rule set into one override, with the diagnostics of one override per path", async () => {
    const files = Array.makeBy(520, (index) => `src/legacy/f${index}.ts`);
    const rules = ["no-debugger", "starship/dead-file"];
    const dir = fixture({
      ...Record.fromEntries(Array.map([...files, "src/kept.ts"], (file) => [file, BAD] as const)),
      "sunsets.yaml": ledger(
        Array.map(files, (path, index) => ({
          id: `legacy-${index}`,
          path,
          rules: index % 2 === 0 ? rules : ["no-debugger"],
        })),
      ),
    });
    const config = generated(dir);
    const waiving = Array.filter(
      config.overrides,
      ({ rules: off }) => off?.["no-debugger"] === "off",
    );
    expect(waiving).toHaveLength(1);
    expect(waiving[0]?.files).toHaveLength(520);

    const single = join(dir, "node_modules/.starship/one-per-path.json");
    writeFileSync(
      single,
      json({
        ...config,
        overrides: Array.flatMap(config.overrides, (override) =>
          waiving.includes(override)
            ? Array.map(override.files, (file) => ({ ...override, files: [file, `${file}/**`] }))
            : [override],
        ),
      }),
    );
    const [grouped, separate] = await Promise.all([
      starshipLint(dir),
      reportOf(["lint", ...LINT_FLAGS, "--format=json", "-c", single, "."], dir),
    ]);
    expect(grouped).toEqual({ exitCode: 1, hits: [flagged("src/kept.ts")] });
    expect(separate).toEqual(grouped);
  });
});
