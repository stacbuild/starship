import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Array, Option, Record, Result, Schema, String } from "effect";
import { INIT_TEMPLATE_PLACEHOLDERS } from "../context/index.ts";
import { runFormatCheck } from "./format.ts";
import { checkSetup, parseCheckArgs, runCheck, runCheckCommand, runCli, runInit } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeBareRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(dir, "node_modules/@stacbuild/starship"), "dir");
  return dir;
}

function makeRepo(): string {
  const dir = makeBareRepo("starship-setup-");
  runInit(dir);
  writeFileSync(
    join(dir, "AGENTS.md"),
    "# Acme\n\nMinimal app. See `packages/<domain-name>/GLOSSARY.md` and `Map<Term>`.\n",
  );
  writeFileSync(
    join(dir, "CONTEXT-MAP.md"),
    "# Acme context map\n\n| Workspace | Kind | Owns |\n| :--- | :--- | :--- |\n| `.` | `tooling` | Root |\n",
  );
  writeFileSync(join(dir, "GLOSSARY.md"), "# Acme Glossary\n\n- **Order:** A purchase.\n");
  return dir;
}

const STALE = "starship/stale-oxlint-config";

const WAIVER_PATH = "packages/*/.oxlintrc.json";

function staleRepo(packs: string, files: Readonly<Record<string, string>> = {}): string {
  const dir = makeRepo();
  const all = {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "acme",
        private: true,
        workspaces: ["packages/*"],
      }),
    ),
    "packages/a/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/a" }),
    ),
    "packages/b/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/b" }),
    ),
    "packages/a/.oxlintrc.json": "{}\n",
    "packages/b/.oxlintrc.json": "{}\n",
    "starship.config.ts": Array.join(
      [
        'import { Starship } from "@stacbuild/starship";',
        `export default Starship.define({ workspaces: { packages: { "@acme/a": { kind: "tooling" }, "@acme/b": { kind: "tooling" } } }, packs: [${packs}] });`,
        "",
      ],
      "\n",
    ),
    ...files,
  };
  for (const [rel, text] of Record.toEntries(all)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

function staleWaiver({
  path = WAIVER_PATH,
  rule = STALE,
  trigger = "{ kind: state, check: Every package lints through Starship }",
}: {
  readonly path?: string;
  readonly rule?: string;
  readonly trigger?: string;
} = {}): string {
  return Array.join(
    [
      "- id: legacy-oxlint",
      `  paths: ["${path}"]`,
      "  reason: Packages move to Starship lint one by one.",
      `  trigger: ${trigger}`,
      '  expires: "2026-07-01"',
      "  remove: Delete each .oxlintrc.json.",
      "  owner: alice",
      "  waiveLint:",
      `    - { rule: ${rule}, path: "${path}" }`,
      "",
    ],
    "\n",
  );
}

function staleFiles(
  dir: string,
  options: Parameters<typeof checkSetup>[1] = {},
): ReadonlyArray<string> {
  return Array.map(
    Array.filter(
      checkSetup(dir, { today: "2026-06-01", ...options }).findings,
      ({ rule }) => rule === STALE,
    ),
    ({ file }) => file,
  );
}

function staleDetail(dir: string, today: string): string | undefined {
  return Option.getOrUndefined(
    Array.findFirst(checkSetup(dir, { today }).findings, ({ rule }) => rule === STALE),
  )?.detail;
}

const BOTH_CONFIGS = ["packages/a/.oxlintrc.json", "packages/b/.oxlintrc.json"];

function captureIo() {
  const out: Array<string> = [];
  const err: Array<string> = [];
  return {
    io: {
      stdout: (text: string) => {
        out.push(text);
      },
      stderr: (text: string) => {
        err.push(text);
      },
    },
    stdout: () => Array.join(out, ""),
    stderr: () => Array.join(err, ""),
  };
}

describe("setup self-check and unified check command", () => {
  test("every INIT_TEMPLATE_PLACEHOLDERS token appears in templates/ outside code spans", () => {
    const templatesDir = join(PACKAGE_ROOT, "templates");
    const combined = Array.join(
      Array.map(
        Array.filter(readdirSync(templatesDir), (name) => String.endsWith(".md")(name)),
        (name) => readFileSync(join(templatesDir, name), "utf8"),
      ),
      "\n",
    );
    for (const token of INIT_TEMPLATE_PLACEHOLDERS) {
      expect(String.includes(token)(combined), `placeholder missing from templates: ${token}`).toBe(
        true,
      );
    }
  });

  test("writes stable node_modules/$schema headers even when @stacbuild/starship resolves through a Bun .bun store symlink", () => {
    const dir = mkdtempSync(join(tmpdir(), "starship-bun-store-"));
    dirs.push(dir);
    const bunStore = join(
      dir,
      "node_modules/.bun/@stacbuild+starship@0.7.0/node_modules/@stacbuild/starship",
    );
    mkdirSync(join(bunStore, "schemas"), { recursive: true });
    writeFileSync(join(bunStore, "schemas/sunsets.schema.json"), "{}\n");
    writeFileSync(join(bunStore, "schemas/papercuts.schema.json"), "{}\n");
    mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
    symlinkSync(
      "../.bun/@stacbuild+starship@0.7.0/node_modules/@stacbuild/starship",
      join(dir, "node_modules/@stacbuild/starship"),
      "dir",
    );

    expect(runInit(dir).exitCode).toBe(0);
    const sunsets = readFileSync(join(dir, "sunsets.yaml"), "utf8");
    const papercuts = readFileSync(join(dir, "papercuts.yaml"), "utf8");
    expect(sunsets).toContain(
      "# yaml-language-server: $schema=./node_modules/@stacbuild/starship/schemas/sunsets.schema.json",
    );
    expect(papercuts).toContain(
      "# yaml-language-server: $schema=./node_modules/@stacbuild/starship/schemas/papercuts.schema.json",
    );
    expect(sunsets).not.toContain("/.bun/");
    expect(papercuts).not.toContain("/.bun/");
  });

  test("setup accepts copies when .claude/skills links to .agents/skills or .agents/skills links to another directory of the repository", () => {
    const shared = makeBareRepo("starship-shared-skills-");
    mkdirSync(join(shared, ".agents/skills"), { recursive: true });
    mkdirSync(join(shared, ".claude"), { recursive: true });
    symlinkSync("../.agents/skills", join(shared, ".claude/skills"), "dir");
    const dangling = makeBareRepo("starship-dangling-shared-");
    mkdirSync(join(dangling, ".claude"), { recursive: true });
    symlinkSync("../.agents/skills", join(dangling, ".claude/skills"), "dir");
    const deep = makeBareRepo("starship-deep-skills-");
    mkdirSync(join(deep, "tools/ai/skills"), { recursive: true });
    mkdirSync(join(deep, ".agents"), { recursive: true });
    symlinkSync("../tools/ai/skills", join(deep, ".agents/skills"), "dir");

    for (const dir of [shared, dangling, deep]) {
      expect(runInit(dir).exitCode).toBe(0);
      expect(runInit(dir, { force: true }).exitCode).toBe(0);
      expect(lstatSync(join(dir, ".agents/skills/writing")).isDirectory()).toBe(true);
      expect(existsSync(join(dir, ".claude/skills/writing/SKILL.md"))).toBe(true);
      expect(checkSetup(dir)).toMatchObject({ blocksAll: false, findings: [] });
    }
    expect(existsSync(join(deep, "tools/ai/skills/oracles-design/references/laws.md"))).toBe(true);
    expect(readFileSync(join(deep, ".prettierignore"), "utf8")).toContain("\n/tools/ai/skills/\n");
  });

  test("setup names each legacy symlink into node_modules once, and init without --force turns them into copies that survive without node_modules", () => {
    const dir = makeRepo();
    for (const skill of readdirSync(join(PACKAGE_ROOT, "skills"))) {
      const path = join(dir, ".agents/skills", skill);
      rmSync(path, { recursive: true });
      symlinkSync(`../../node_modules/@stacbuild/starship/skills/${skill}`, path, "dir");
    }
    const legacy = checkSetup(dir).findings;
    expect(legacy).toHaveLength(10);
    expect(legacy.at(-1)).toMatchObject({
      rule: "starship/skill-copies",
      file: ".agents/skills/writing",
      detail:
        ".agents/skills/writing is a symlink into the installed package, so it is broken in a checkout without node_modules",
    });
    const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");

    rmSync(join(dir, "node_modules/@stacbuild/starship"));
    expect(checkSetup(dir).findings).toHaveLength(10);
    expect(runInit(dir).stdout).toContain(
      "✓ replaced the symlink .agents/skills/writing with a copy",
    );
    expect(checkSetup(dir).findings).toEqual([]);
    expect(existsSync(join(dir, ".claude/skills/oracles-design/references/laws.md"))).toBe(true);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(agents);
  });

  test("setup reports missing, edited, extra, and foreign skill files, and reads CRLF checkouts as equal", () => {
    const dir = makeRepo();
    const agents = join(dir, ".agents/skills");
    const writing = join(agents, "writing/SKILL.md");
    writeFileSync(writing, String.replaceAll("\n", "\r\n")(readFileSync(writing, "utf8")));
    expect(checkSetup(dir).findings).toEqual([]);

    writeFileSync(join(agents, "sunsets/SKILL.md"), "# starship sunsets, edited\n");
    writeFileSync(join(agents, "oracles-design/references/extra.md"), "# Extra\n");
    rmSync(join(agents, "oracles-setup"), { recursive: true });
    writeFileSync(join(agents, "log-papercut/SKILL.md"), "# Ours\n");
    expect(Array.map(checkSetup(dir).findings, ({ detail }) => detail)).toEqual([
      ".agents/skills/log-papercut is not the Starship skill of that name; rename or remove it, then run `bunx starship init`",
      ".agents/skills/oracles-design differs from the installed @stacbuild/starship: references/extra.md is not a file of the installed skill",
      "missing Starship skill .agents/skills/oracles-setup",
      ".agents/skills/sunsets differs from the installed @stacbuild/starship: SKILL.md differs",
    ]);
  });

  test("setup asks for a CLAUDE.md that loads AGENTS.md, by import or by symlink", () => {
    const dir = makeRepo();
    const claude = join(dir, "CLAUDE.md");
    const details = () =>
      Array.map(checkSetup(dir).findings, ({ rule, detail }) => `${rule}: ${detail}`);
    expect(details()).toEqual([]);
    rmSync(claude);
    expect(details()).toEqual([
      "starship/claude-md: missing CLAUDE.md with the line `@AGENTS.md`, so Claude Code never loads AGENTS.md",
    ]);
    writeFileSync(claude, "# Claude notes, see docs/AGENTS.md\n");
    expect(details()).toEqual([
      "starship/claude-md: CLAUDE.md does not import AGENTS.md, so Claude Code never loads it; add the line `@AGENTS.md`",
    ]);
    writeFileSync(claude, "# Claude notes\n\n@./AGENTS.md\n");
    expect(details()).toEqual([]);
    rmSync(claude);
    symlinkSync("AGENTS.md", claude);
    expect(details()).toEqual([]);
    rmSync(claude);
    writeFileSync(join(dir, ".claude/CLAUDE.md"), "@../AGENTS.md\n");
    expect(details()).toEqual([]);
  });

  test("the format step skips unformatted Markdown under .agents/skills and .claude/skills, and init keeps a plain bun fmt out of them", async () => {
    const dir = makeRepo();
    const unformatted = "# Vendored\n\n*  one\n*  two\n";
    for (const file of [".agents/skills/blood/SKILL.md", ".claude/skills/local/notes/a.md"]) {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), unformatted);
    }
    Bun.spawnSync([process.execPath, "fmt", "--no-script"], { cwd: dir });
    expect(readFileSync(join(dir, ".agents/skills/blood/SKILL.md"), "utf8")).toBe(unformatted);
    expect(checkSetup(dir).findings).toEqual([]);

    rmSync(join(dir, ".prettierignore"));
    const skipped = captureIo();
    expect(await runFormatCheck(dir, skipped.io)).toBe(0);
    writeFileSync(join(dir, "notes.md"), unformatted);
    const own = captureIo();
    expect(await runFormatCheck(dir, own.io)).toBe(1);
    expect(own.stdout()).toBe(
      "✗ format: 1 file(s) need formatting; run `bun fmt --no-script --ignore-pattern='.agents/skills/**' --ignore-pattern='.claude/skills/**'`\n    notes.md\n",
    );
    const suggested = /run `bun (?<args>[^`]+)`/.exec(own.stdout())?.groups?.["args"] ?? "";
    Bun.spawnSync(["sh", "-c", `"$0" ${suggested}`, process.execPath], { cwd: dir });
    expect(readFileSync(join(dir, "notes.md"), "utf8")).not.toBe(unformatted);
    expect(readFileSync(join(dir, ".agents/skills/blood/SKILL.md"), "utf8")).toBe(unformatted);
    expect(checkSetup(dir).findings).toEqual([]);
  });

  test("the format step skips .codex/skills once it exists, and init adds it to .prettierignore without copying skills there", async () => {
    const dir = makeRepo();
    Bun.spawnSync([process.execPath, "fmt", "--no-script"], { cwd: dir });
    const skill = join(dir, ".codex/skills/foo/SKILL.md");
    const unformatted = "# Foo\n\n*  one\n*  two\n";
    mkdirSync(join(skill, ".."), { recursive: true });
    writeFileSync(skill, unformatted);
    rmSync(join(dir, ".prettierignore"), { force: true });
    expect(await runFormatCheck(dir, captureIo().io)).toBe(0);

    runInit(dir);
    expect(readFileSync(join(dir, ".prettierignore"), "utf8")).toContain("\n/.codex/skills/\n");
    expect(readdirSync(join(dir, ".codex/skills"))).toEqual(["foo"]);
    Bun.spawnSync([process.execPath, "fmt", "--no-script"], { cwd: dir });
    expect(readFileSync(skill, "utf8")).toBe(unformatted);
    expect(checkSetup(dir).findings).toEqual([]);
  });

  test("init appends the skill directories to .prettierignore once, and writes none when bunfig.toml already ignores Markdown", () => {
    const own = makeBareRepo("starship-ignore-own-");
    writeFileSync(join(own, ".prettierignore"), "dist");
    expect(runInit(own).stdout).toContain("✓ updated .prettierignore");
    const written = readFileSync(join(own, ".prettierignore"), "utf8");
    expect(written).toStartWith("dist\n# Agent skills");
    expect(written).toEndWith("\n/.agents/skills/\n/.claude/skills/\n");
    runInit(own);
    expect(readFileSync(join(own, ".prettierignore"), "utf8")).toBe(written);

    const covered = makeBareRepo("starship-ignore-covered-");
    writeFileSync(join(covered, "bunfig.toml"), '[fmt]\nignorePatterns = ["**/*.md"]\n');
    runInit(covered);
    expect(existsSync(join(covered, ".prettierignore"))).toBe(false);
  });

  test("detects stale Oxlint configs, bunfig [lint], bad skill links, invalid oxlint rules, ledger placeholders, and scoped blocking", () => {
    const dir = makeRepo();
    expect(checkSetup(dir)).toMatchObject({ blocksAll: false, findings: [] });
    expect(runCheck(dir, { today: "2026-06-01" }).exitCode).toBe(0);

    writeFileSync(join(dir, "oxlint.config.ts"), "export default {};\n");
    writeFileSync(join(dir, "bunfig.toml"), "# [lint] comment only\n[fmt]\nsemi = true\n");
    const stale = checkSetup(dir);
    expect(stale.blocksAll).toBe(false);
    expect(Array.map(stale.findings, (finding) => finding.rule)).toEqual([
      "starship/stale-oxlint-config",
    ]);

    rmSync(join(dir, "oxlint.config.ts"));
    writeFileSync(join(dir, "bunfig.toml"), '[lint.rules]\n"no-console" = "off"\n');
    expect(Array.map(checkSetup(dir).findings, (finding) => finding.rule)).toEqual([
      "starship/bunfig-lint",
    ]);
    rmSync(join(dir, "bunfig.toml"));

    rmSync(join(dir, ".agents/skills/writing"), { recursive: true });
    symlinkSync(
      join(dir, "node_modules/@stacbuild/starship/skills/gone"),
      join(dir, ".agents/skills/gone"),
    );
    const skillIssues = checkSetup(dir);
    expect(
      Array.some(skillIssues.findings, (f) =>
        String.includes("missing Starship skill .agents/skills/writing")(f.detail),
      ),
    ).toBe(true);
    expect(
      Array.some(skillIssues.findings, (f) =>
        String.includes("broken Starship skill symlink")(f.detail),
      ),
    ).toBe(true);
    rmSync(join(dir, ".agents/skills/gone"));
    runInit(dir);

    writeFileSync(
      join(dir, "sunsets.yaml"),
      "# yaml-language-server: $schema=__STARSHIP_SUNSETS_SCHEMA__\n[]\n",
    );
    expect(Array.map(checkSetup(dir).findings, (finding) => finding.rule)).toEqual([
      "starship/ledger-schema-placeholder",
    ]);
    writeFileSync(join(dir, "sunsets.yaml"), "[]\n");

    const oldBun = checkSetup(dir, { checkLint: true, bunVersion: "1.4.4" });
    expect(oldBun.blocksAll).toBe(false);
    expect(oldBun.blocksLint).toBe(true);
    expect(oldBun.findings[0]?.rule).toBe("starship/bun-version");

    const badOxlintDir = makeRepo();
    writeFileSync(
      join(badOxlintDir, "starship.config.ts"),
      'import { Starship } from "@stacbuild/starship";\nexport default Starship.define({ workspaces: { packages: {} }, packs: [Starship.core(), Starship.oxlint({ overrides: [{ files: ["src/a.ts"], rules: { "no-console": "loud" } }] })] });\n',
    );
    expect(checkSetup(badOxlintDir)).toMatchObject({ blocksAll: true });
  });

  test("reports a stale Oxlint config only once a pack enables Starship lint, and a bunfig [lint] section always", () => {
    const enabled = {
      "Starship.boundaries()": false,
      "Starship.boundaries(), Starship.tsconfig(), Starship.sunsets()": false,
      "Starship.core()": true,
      "Starship.boundaries(), Starship.lintBugs()": true,
      "Starship.boundaries(), Starship.lintStyle()": true,
      "Starship.boundaries(), Starship.oxlint({})": true,
    };
    for (const [packs, reports] of Record.toEntries(enabled)) {
      const dir = staleRepo(packs);
      expect({ packs, stale: staleFiles(dir) }).toEqual({
        packs,
        stale: reports ? BOTH_CONFIGS : [],
      });
      writeFileSync(join(dir, "bunfig.toml"), '[lint.rules]\n"no-console" = "off"\n');
      expect(Array.map(checkSetup(dir).findings, ({ rule }) => rule)).toContain(
        "starship/bunfig-lint",
      );
    }
  });

  test("an active sunset waiveLint entry waives the stale Oxlint configs its path matches, in the setup and ledgers steps", () => {
    const packs = "Starship.boundaries(), Starship.lintBugs(), Starship.sunsets()";
    for (const path of [WAIVER_PATH, "**/.oxlintrc.json", "./packages/*/.oxlintrc.json"]) {
      const dir = staleRepo(packs, { "sunsets.yaml": staleWaiver({ path }) });
      expect(checkSetup(dir, { today: "2026-06-01" }).findings).toEqual([]);
      const checked = runCheck(dir, { today: "2026-06-01", steps: ["ledgers"] });
      expect({ path, exitCode: checked.exitCode, stdout: checked.stdout }).toMatchObject({
        path,
        exitCode: 0,
      });
      expect(checked.stdout).not.toContain("✗");
    }

    const one = staleRepo(packs, {
      "sunsets.yaml": staleWaiver({ path: "packages/a" }),
      ".oxlintrc.json": "{}\n",
    });
    expect(staleFiles(one)).toEqual([".oxlintrc.json", "packages/b/.oxlintrc.json"]);

    for (const path of ["packages/[a]", "packages/[a]/.oxlintrc.json"]) {
      const bracketed = staleRepo(packs, {
        "sunsets.yaml": staleWaiver({ path }),
        "packages/[a]/package.json": '{ "name": "@acme/bracketed" }\n',
        "packages/[a]/.oxlintrc.json": "{}\n",
      });
      expect(staleFiles(bracketed)).toContain("packages/b/.oxlintrc.json");
      expect(staleFiles(bracketed)).not.toContain("packages/[a]/.oxlintrc.json");
    }
  });

  test("an expired, triggered, invalid, unrelated, or undeclared sunset waives no stale Oxlint config, and the finding names why", () => {
    const packs = "Starship.boundaries(), Starship.lintBugs(), Starship.sunsets()";
    const plain = "stale Oxlint config packages/a/.oxlintrc.json conflicts with starship.config.ts";

    const expiring = staleRepo(packs, { "sunsets.yaml": staleWaiver() });
    expect(staleFiles(expiring, { today: "2026-06-30" })).toEqual([]);
    expect(staleFiles(expiring, { today: "2026-07-01" })).toEqual(BOTH_CONFIGS);
    expect(staleDetail(expiring, "2026-07-02")).toBe(
      `${plain}; sunset legacy-oxlint no longer waives it: expired on 2026-07-01 (today: 2026-07-02)`,
    );
    expect(runCheck(expiring, { today: "2026-07-02", steps: ["ledgers"] }).exitCode).toBe(1);
    expect(staleFiles(expiring, { today: "2026-07-02", warnDue: true })).toEqual([]);

    const triggered = staleRepo(packs, {
      "sunsets.yaml": staleWaiver({ trigger: '{ kind: command, run: "true" }' }),
    });
    expect(staleFiles(triggered)).toEqual(BOTH_CONFIGS);
    expect(staleFiles(triggered, { runCommands: false })).toEqual([]);

    const invalid = staleRepo(packs, {
      "sunsets.yaml": String.replace("  owner: alice\n", "")(staleWaiver()),
    });
    expect(staleFiles(invalid)).toEqual(BOTH_CONFIGS);
    expect(staleDetail(invalid, "2026-06-01")).toBe(
      `${plain}; sunsets.yaml is invalid, so it waives nothing`,
    );

    const unrelated = [
      staleRepo(packs, { "sunsets.yaml": staleWaiver({ rule: "no-console" }) }),
      staleRepo(packs, { "sunsets.yaml": staleWaiver({ path: "packages/*/package.json" }) }),
      staleRepo(packs, { "sunsets.yaml": "[]\n" }),
      staleRepo("Starship.boundaries(), Starship.lintBugs()", { "sunsets.yaml": staleWaiver() }),
    ];
    for (const dir of unrelated) {
      expect(staleFiles(dir)).toEqual(BOTH_CONFIGS);
      expect(staleDetail(dir, "2026-06-01")).toBe(plain);
    }
  });

  test("flags the retired starship/no-em-dash rule in Starship.oxlint rules and overrides and in sunset waiveLint, and blocks lint only", () => {
    const dir = makeRepo();
    writeFileSync(
      join(dir, "starship.config.ts"),
      Array.join(
        [
          'import { Starship } from "@stacbuild/starship";',
          "export default Starship.define({ workspaces: { packages: {} }, packs: [",
          "  Starship.core(),",
          "  Starship.sunsets(),",
          '  Starship.oxlint({ rules: { "starship/no-em-dash": "off", "no-console": "off" }, overrides: [{ files: ["docs/**"], rules: { "starship/no-em-dash": "off" } }] }),',
          "] });",
          "",
        ],
        "\n",
      ),
    );
    writeFileSync(join(dir, "legacy.md"), "# Legacy\n");
    writeFileSync(
      join(dir, "sunsets.yaml"),
      Array.join(
        [
          "- id: legacy-dashes",
          "  paths: [legacy.md]",
          "  reason: Imported notes keep their punctuation until rewritten.",
          "  trigger: { kind: state, check: Notes rewritten }",
          '  expires: "2026-07-01"',
          "  remove: Rewrite legacy.md.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: legacy.md, rule: starship/no-em-dash }",
          "",
        ],
        "\n",
      ),
    );

    const report = checkSetup(dir);
    expect(report).toMatchObject({ blocksAll: false, blocksLint: true });
    expect(
      Array.map(report.findings, ({ rule, file, detail }) => ({
        rule,
        file,
        detail: String.split(detail, ";")[0],
      })),
    ).toEqual([
      {
        rule: "starship/retired-lint-rule",
        file: "starship.config.ts",
        detail: "Starship.oxlint({ rules }) names the retired lint rule starship/no-em-dash",
      },
      {
        rule: "starship/retired-lint-rule",
        file: "starship.config.ts",
        detail:
          "Starship.oxlint({ overrides }) entry 0 names the retired lint rule starship/no-em-dash",
      },
      {
        rule: "starship/retired-lint-rule",
        file: "sunsets.yaml",
        detail:
          "sunset legacy-dashes waiveLint for legacy.md names the retired lint rule starship/no-em-dash",
      },
    ]);
    expect(report.findings[0]?.detail).toContain("Starship.prose({ exclude })");
    expect(runCli(["explain", "starship/retired-lint-rule"], dir).stdout).toContain(
      "why: A lint rule Starship retired no longer exists in its plugin",
    );

    const check = runCheck(dir, { today: "2026-06-01" });
    expect(check.exitCode).toBe(2);
    expect(check.stdout).toContain(
      "✗ setup starship/retired-lint-rule: Starship.oxlint({ rules })",
    );
    expect(check.stdout).toContain("✓ dag:");
  });

  test("parseCheckArgs parses --help, --fast, --only, and rejects invalid combinations", () => {
    expect(Result.getOrUndefined(parseCheckArgs(["--help"]))?.help).toBe(true);
    expect(parseCheckArgs(["--fast"]).pipe(Result.getOrUndefined)).toEqual({
      help: false,
      fast: true,
      only: undefined,
      skipCommands: false,
      keepGoing: false,
      warnDue: false,
      since: undefined,
      summary: false,
      packages: [],
    });
    expect(
      parseCheckArgs(["--only", "dag,lint", "--warn-due"]).pipe(Result.getOrUndefined),
    ).toEqual({
      help: false,
      fast: false,
      only: ["dag", "lint"],
      skipCommands: false,
      keepGoing: false,
      warnDue: true,
      since: undefined,
      summary: false,
      packages: [],
    });
    expect(Result.getOrUndefined(parseCheckArgs(["--only=setup,context"]))?.only).toEqual([
      "setup",
      "context",
    ]);
    expect(Result.getOrUndefined(parseCheckArgs(["--keep-going"]))?.keepGoing).toBe(true);
    expect(parseCheckArgs(["--fast", "--only=dag"]).pipe(Result.isFailure)).toBe(true);
    expect(parseCheckArgs(["--only=bogus"]).pipe(Result.isFailure)).toBe(true);
    expect(parseCheckArgs(["--only=dag,"]).pipe(Result.isFailure)).toBe(true);
    expect(parseCheckArgs(["--only"]).pipe(Result.isFailure)).toBe(true);
  });

  test("synchronous runCheck and runCli reject async steps clearly", () => {
    const dir = makeRepo();
    const syncCheck = runCheck(dir, { steps: ["lint"] });
    expect(syncCheck.exitCode).toBe(1);
    expect(syncCheck.stderr).toContain("runCheckCommand");
    expect(runCheck(dir, { steps: ["typecheck", "format"] }).stderr).toContain("typecheck, format");

    const syncCli = runCli(["check", "--only=lint"], dir);
    expect(syncCli.exitCode).toBe(1);
    expect(syncCli.stderr).toContain("runCheckCommand");
    expect(runCli(["check", "--help"], dir).exitCode).toBe(0);
  });

  test("runCheckCommand scopes blocking to affected steps, runs unaffected steps, and keeps highest exit code", async () => {
    const dir = makeRepo();
    writeFileSync(
      join(dir, "starship.config.ts"),
      'import { Starship } from "@stacbuild/starship";\nexport default Starship.define({ workspaces: { packages: {} }, packs: [Starship.core(), Starship.oracle({ lock: false }), Starship.sunsets(), Starship.papercuts(), Starship.context()] });\n',
    );

    const calls: Array<string> = [];
    const io1 = captureIo();
    const ok = await runCheckCommand([], dir, {
      io: io1.io,
      today: "2026-06-01",
      bunVersion: "1.5.0",
      runTypecheckStep: async () => {
        calls.push("typecheck");
        return 0;
      },
      runFormatStep: async () => {
        calls.push("format");
        return 0;
      },
      runLintStep: async () => {
        calls.push("lint");
        return 0;
      },
      runOwnershipStep: async () => {
        calls.push("ownership");
        return 0;
      },
      runOracleStep: async () => {
        calls.push("oracle");
        return 0;
      },
    });
    expect(ok).toBe(0);
    expect(calls).toEqual(["typecheck", "format", "lint", "ownership", "oracle"]);
    expect(io1.stdout()).toContain("✓ check: passed");

    calls.length = 0;
    const ioHelp = captureIo();
    expect(await runCheckCommand(["--help"], dir, { io: ioHelp.io })).toBe(0);
    expect(ioHelp.stdout()).toContain("Usage: starship");

    const ioFast = captureIo();
    const fast = await runCheckCommand(["--fast"], dir, {
      io: ioFast.io,
      today: "2026-06-01",
      runTypecheckStep: async () => {
        calls.push("typecheck");
        return 0;
      },
      runFormatStep: async () => {
        calls.push("format");
        return 0;
      },
      runLintStep: async () => {
        calls.push("lint");
        return 0;
      },
      runOwnershipStep: async () => {
        calls.push("ownership");
        return 0;
      },
      runOracleStep: async () => {
        calls.push("oracle");
        return 0;
      },
    });
    expect(fast).toBe(0);
    expect(calls).toEqual(["typecheck", "format", "lint", "ownership"]);

    calls.length = 0;
    writeFileSync(join(dir, "oxlint.config.ts"), "export default {};\n");
    const ioNonBlocking = captureIo();
    const maxExit = await runCheckCommand(["--keep-going"], dir, {
      io: ioNonBlocking.io,
      today: "2026-06-01",
      bunVersion: "1.5.0",
      runTypecheckStep: async () => {
        calls.push("typecheck");
        return 0;
      },
      runFormatStep: async () => {
        calls.push("format");
        return 0;
      },
      runLintStep: async () => {
        calls.push("lint");
        return 2;
      },
      runOwnershipStep: async () => {
        calls.push("ownership");
        return 0;
      },
      runOracleStep: async () => {
        calls.push("oracle");
        return 1;
      },
    });
    expect(maxExit).toBe(2);
    expect(calls).toEqual(["typecheck", "format", "lint", "ownership", "oracle"]);
    expect(ioNonBlocking.stdout()).toContain("starship/stale-oxlint-config");
    expect(ioNonBlocking.stdout()).toContain("✗ check: failed (exit 2)");
    rmSync(join(dir, "oxlint.config.ts"));

    const ioDisabled = captureIo();
    const disabled = await runCheckCommand(["--only=lock"], dir, {
      io: ioDisabled.io,
      today: "2026-06-01",
    });
    expect(disabled).toBe(1);
    expect(ioDisabled.stderr()).toContain('step "lock" is not enabled by starship.config.ts');
  });

  test("runCheckCommand skips the oracle step and names the failed steps when the lock or a static step fails, and --keep-going runs it", async () => {
    const dir = makeRepo();
    writeFileSync(
      join(dir, "starship.config.ts"),
      'import { Starship } from "@stacbuild/starship";\nexport default Starship.define({ workspaces: { packages: {} }, packs: [Starship.core(), Starship.oracle({ lock: {} })] });\n',
    );
    writeFileSync(join(dir, "oracles.lock"), "gone-law: [\n");
    const run = async (args: ReadonlyArray<string>, lint: number) => {
      const captured = captureIo();
      const calls: Array<string> = [];
      const step = (name: string, exitCode: number) => async () => {
        calls.push(name);
        return exitCode;
      };
      const exitCode = await runCheckCommand(args, dir, {
        io: captured.io,
        today: "2026-06-01",
        bunVersion: "1.5.0",
        runTypecheckStep: step("typecheck", 0),
        runFormatStep: step("format", 0),
        runLintStep: step("lint", lint),
        runOwnershipStep: step("ownership", 0),
        runOracleStep: step("oracle", 0),
      });
      return { exitCode, calls, stdout: captured.stdout() };
    };

    const unlocked = await run([], 1);
    expect(unlocked.exitCode).toBe(1);
    expect(unlocked.calls).toEqual(["typecheck", "format", "lint", "ownership"]);
    expect(unlocked.stdout).toContain(
      "- skipped oracle (lock, lint failed; pass --keep-going to run it anyway)\n",
    );
    expect(unlocked.stdout).toContain("✗ check: failed (exit 1)");
    expect(unlocked.stdout).not.toContain("$ starship oracle\n");

    const kept = await run(["--keep-going"], 1);
    expect(kept.exitCode).toBe(1);
    expect(kept.calls).toEqual(["typecheck", "format", "lint", "ownership", "oracle"]);
    expect(kept.stdout).not.toContain("skipped oracle");

    const fast = await run(["--fast"], 0);
    expect(fast.exitCode).toBe(1);
    expect(fast.calls).toEqual(["typecheck", "format", "lint", "ownership"]);
    expect(fast.stdout).not.toContain("skipped oracle");

    const only = await run(["--only=lock,oracle"], 0);
    expect(only.exitCode).toBe(1);
    expect(only.calls).toEqual([]);
    expect(only.stdout).toContain("- skipped oracle (lock failed;");
    expect((await run(["--only=oracle"], 0)).calls).toEqual(["oracle"]);
  });
});
