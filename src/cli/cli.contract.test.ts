import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import type { StarshipConfigInput } from "../core/index.ts";
import { CORE_RULE_META, formatRuleExplanation } from "../core/index.ts";
import { loadStarshipConfig } from "../dag/index.ts";
import { EFFECT_RULE_META } from "../effect/index.ts";
import { LINT_RULE_META } from "../lint/index.ts";
import {
  runCheck,
  runCli,
  runDag,
  runInit,
  runLint,
  runPapercutTriage,
  runSchemas,
} from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";
import { syncStarshipSkills, starshipSkills } from "./skills.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-cli-"));
  dirs.push(dir);
  return dir;
}

function makeInstalledRepo(): string {
  const dir = makeTempDir();
  mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(dir, "node_modules/@stacbuild/starship"), "dir");
  return dir;
}

const SkillFrontMatter = Schema.Struct({ name: Schema.String, description: Schema.String });

function filesUnder(dir: string): Readonly<Record<string, string>> {
  return Record.fromEntries(
    Array.map(
      Array.sort(
        Array.map(
          Array.filter(readdirSync(dir, { recursive: true, withFileTypes: true }), (entry) =>
            entry.isFile(),
          ),
          (entry) => join(entry.parentPath, entry.name),
        ),
        Order.make<string>((a, b) => String.localeCompare(b)(a)),
      ),
      (file) => [relative(dir, file), readFileSync(file, "utf8")],
    ),
  );
}

type WorkspaceManifest = {
  readonly name: string;
  readonly version?: string;
  readonly exports?: string;
  readonly private?: boolean;
  readonly workspaces?: ReadonlyArray<string>;
  readonly dependencies?: Readonly<Record<string, string>>;
};

function writeWorkspace(dir: string, rel: string, manifest: WorkspaceManifest) {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(
    join(dir, rel),
    Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(manifest)),
  );
}

function writeConfig(dir: string, config: StarshipConfigInput) {
  writeFileSync(
    join(dir, "starship.config.ts"),
    `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(config))};\n`,
  );
}

function fillStarterDocs(dir: string) {
  writeFileSync(join(dir, "AGENTS.md"), "# Acme\n\nMinimal app.\n");
  writeFileSync(join(dir, "CLAUDE.md"), "@AGENTS.md\n");
  writeFileSync(
    join(dir, "CONTEXT-MAP.md"),
    "# Acme context map\n\n| Workspace | Kind | Owns |\n| :--- | :--- | :--- |\n| `.` | `tooling` | Root |\n",
  );
  writeFileSync(join(dir, "GLOSSARY.md"), "# Acme Glossary\n\n- **Order:** A customer purchase.\n");
}

function lintBinary(dir: string, extraArgs: ReadonlyArray<string> = []) {
  const proc = Bun.spawnSync(
    [process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), "lint", ...extraArgs],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return { exitCode: proc.exitCode, stderr: proc.stderr.toString("utf8") };
}

function oracleFile(id: string, statement: string): string {
  return Array.join(
    [
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      `oracleProperty({ id: ${id}, law: { statement: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(statement))} } });`,
      "",
    ],
    "\n",
  );
}

const APPS: StarshipConfigInput = {
  workspaces: {
    packages: {
      "@x/api": { kind: "service" },
      "@x/web": { kind: "service" },
      "@x/worker": { kind: "service" },
    },
  },
  packs: [{ pack: "core" }, { pack: "sunsets" }],
};

function readmeWaiver(rule: string): string {
  return Array.join(
    [
      "- id: source-readme",
      "  paths: [src/README.md]",
      "  reason: The readme moves into docs/ in its own pull request.",
      "  trigger: { kind: state, check: Readme moved }",
      '  expires: "2026-07-01"',
      "  remove: Delete src/README.md.",
      "  owner: alice",
      "  waiveLint:",
      `    - { path: src/README.md, rule: ${rule} }`,
      "",
    ],
    "\n",
  );
}

function checkOrdersRepo(context: Readonly<Record<string, unknown>>) {
  const dir = makeInstalledRepo();
  fillStarterDocs(dir);
  syncStarshipSkills(dir, true);
  writeConfig(dir, {
    workspaces: { packages: { "@acme/orders": { kind: "domain" } } },
    packs: [{ pack: "boundaries" }, { pack: "context", ...context }, { pack: "sunsets" }],
  });
  writeWorkspace(dir, "package.json", { name: "acme", workspaces: ["packages/*"] });
  mkdirSync(join(dir, "packages/orders"), { recursive: true });
  writeWorkspace(dir, "packages/orders/package.json", { name: "@acme/orders" });
  mkdirSync(join(dir, "fixtures/one"), { recursive: true });
  writeFileSync(join(dir, "fixtures/one/README.md"), "# One\n");
  writeFileSync(join(dir, "sunsets.yaml"), "[]\n");
  writeFileSync(join(dir, "CONTEXT-MAP.md"), "# Acme\n\n- `packages/orders`: orders.\n");
  writeFileSync(
    join(dir, "packages/orders/GLOSSARY.md"),
    "# Orders glossary\n\n- **Refund:** Money sent back.\n",
  );
  return runCheck(dir, {
    today: "2026-06-01",
    steps: ["context"],
    explicitOnly: ["context"],
  });
}

describe("@stacbuild/starship/cli", () => {
  test("init scaffolds starter templates without oxlint.config.ts, flags unfilled placeholders, and passes once filled", () => {
    const dir = makeInstalledRepo();
    writeFileSync(join(dir, "GLOSSARY.md"), "# Custom Glossary\n");

    const init = runInit(dir);
    expect(init.exitCode).toBe(0);
    for (const file of [
      "sunsets.yaml",
      "papercuts.yaml",
      "AGENTS.md",
      "starship.config.ts",
      "CONTEXT-MAP.md",
    ]) {
      expect(existsSync(join(dir, file)), file).toBe(true);
      expect(init.stdout).toContain(`✓ created ${file}`);
    }
    expect(existsSync(join(dir, "oxlint.config.ts"))).toBe(false);
    expect(init.stdout).toContain(
      "- skipped GLOSSARY.md (already exists; pass --force to overwrite)",
    );
    expect(readFileSync(join(dir, "GLOSSARY.md"), "utf8")).toBe("# Custom Glossary\n");
    const formatNote =
      "Starship wrote the created files in its own format; run `bun fmt` before `starship check`, which fails on an unformatted file.\n";
    expect(init.stdout).toEndWith(formatNote);
    expect(runInit(dir).stdout).not.toContain(formatNote);

    for (const ledger of ["sunsets.yaml", "papercuts.yaml"]) {
      const firstLine = String.split(readFileSync(join(dir, ledger), "utf8"), "\n")[0] ?? "";
      const match = Option.getOrNull(String.match(/\$schema=(\S+)/)(firstLine));
      expect(match?.[1], `${ledger} missing $schema header`).toBeDefined();
      const target = resolve(dir, match?.[1] ?? "");
      expect(existsSync(target), `${ledger} schema target missing: ${target}`).toBe(true);
    }

    const unfilled = runCheck(dir, { today: "2026-06-01" });
    expect(unfilled.exitCode).toBe(1);
    expect(unfilled.stdout).toContain("✓ setup: valid");
    expect(unfilled.stdout).toContain("unfilled template placeholder: <Project Name>");

    fillStarterDocs(dir);
    const check = runCheck(dir, { today: "2026-06-01" });
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("✓ setup: valid");
    expect(check.stdout).toContain("✓ sunsets.yaml");
    expect(check.stdout).toContain("✓ papercuts.yaml");
    expect(check.stdout).toContain("✓ dag: 0 workspace(s), 0 production edge(s), acyclic");
    expect(check.stdout).toContain("✓ context");
    expect(check.stdout).toContain("✓ prose: clean across");
  });

  test("init copies every Starship skill with its nested files into .agents/skills, links .claude/skills to the copies, and leaves current copies alone", () => {
    const skills = starshipSkills();
    expect(Array.map(skills, (skill) => skill.name)).toEqual([
      "log-papercut",
      "oracles-design",
      "oracles-evaluate-review",
      "oracles-explore",
      "oracles-review",
      "oracles-setup",
      "starship-architecture",
      "starship-effect",
      "sunsets",
      "writing",
    ]);
    const dir = makeTempDir();
    const first = runInit(dir);
    for (const skill of skills) {
      const agents = join(dir, ".agents/skills", skill.name);
      const claude = join(dir, ".claude/skills", skill.name);
      expect(lstatSync(agents).isDirectory(), agents).toBe(true);
      expect(filesUnder(agents)).toEqual(filesUnder(skill.dir));
      expect(readlinkSync(claude)).toBe(`../../.agents/skills/${skill.name}`);
      expect(first.stdout).toContain(`✓ copied .agents/skills/${skill.name}\n`);
      expect(first.stdout).toContain(
        `✓ linked .claude/skills/${skill.name} -> ../../.agents/skills/${skill.name}`,
      );
    }
    expect(
      existsSync(join(dir, ".agents/skills/oracles-design/references/laws.md")),
      "nested reference files",
    ).toBe(true);

    const again = runInit(dir);
    expect(again.exitCode).toBe(0);
    expect(again.stdout).not.toContain("✓");
    expect(again.stdout).toContain(
      "- skipped .agents/skills/writing (matches the installed skill)",
    );
    expect(again.stdout).toContain("- skipped .claude/skills/writing (already linked)");
  });

  test("every shipped skill has front matter that strict YAML parsers read, a description under 1,024 characters, and only relative links that resolve", () => {
    for (const skill of starshipSkills()) {
      const text = readFileSync(join(skill.dir, "SKILL.md"), "utf8");
      const [, frontMatter = ""] = String.split(text, /^---$/m);
      const { name, description } = Result.getOrThrow(
        Schema.decodeUnknownResult(SkillFrontMatter)(Bun.YAML.parse(frontMatter)),
      );
      expect(name).toBe(skill.name);
      expect(description.length, skill.name).toBeLessThan(1024);
      for (const [file, content] of Record.toEntries(filesUnder(skill.dir))) {
        for (const [, target = ""] of String.matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)(
          content,
        )) {
          const path = join(skill.dir, file, "..", target);
          expect(existsSync(path), `${skill.name}/${file} links ${target}`).toBe(true);
        }
      }
    }
  });

  test("init updates a Starship copy of another version, replaces a link elsewhere only with --force, and never replaces a skill Starship does not own", () => {
    const dir = makeTempDir();
    runInit(dir);
    const agents = join(dir, ".agents/skills");
    const design = join(agents, "oracles-design");
    writeFileSync(join(design, "SKILL.md"), "# Old oracles-design for starship 0.1.0\n");
    rmSync(join(design, "references/laws.md"));
    writeFileSync(join(design, "references/retired.md"), "# Retired\n");
    const other = join(dir, "other-skill");
    mkdirSync(other);
    rmSync(join(agents, "writing"), { recursive: true });
    symlinkSync("../../other-skill", join(agents, "writing"));
    const own = join(dir, ".claude/skills/sunsets");
    rmSync(own);
    mkdirSync(own);
    writeFileSync(join(own, "SKILL.md"), "# local\n");

    const synced = runInit(dir);
    expect(synced.stdout).toContain("✓ updated .agents/skills/oracles-design\n");
    const shipped =
      Option.getOrUndefined(
        Array.findFirst(starshipSkills(), (skill) => skill.name === "oracles-design"),
      )?.dir ?? "";
    expect(filesUnder(design)).toEqual(filesUnder(shipped));
    expect(synced.stdout).toContain(
      "- skipped .agents/skills/writing (a symlink to ../../other-skill; pass --force to replace it)",
    );
    expect(realpathSync(join(agents, "writing"))).toBe(realpathSync(other));

    const forced = runInit(dir, { force: true });
    expect(forced.stdout).toContain("✓ replaced the symlink .agents/skills/writing with a copy");
    expect(lstatSync(join(agents, "writing")).isDirectory()).toBe(true);
    expect(existsSync(other)).toBe(true);
    for (const result of [synced, forced]) {
      expect(result.stdout).toContain(
        "- skipped .claude/skills/sunsets (not a Starship skill; rename or remove it to get the Starship one)",
      );
    }
    expect(readFileSync(join(own, "SKILL.md"), "utf8")).toBe("# local\n");
  });

  test("init creates CLAUDE.md with the AGENTS.md import, and never writes through a CLAUDE.md that already loads AGENTS.md", () => {
    const fresh = makeTempDir();
    expect(runInit(fresh).stdout).toContain("✓ created CLAUDE.md\n");
    expect(readFileSync(join(fresh, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");

    const linked = makeTempDir();
    writeFileSync(join(linked, "AGENTS.md"), "# Acme\n");
    symlinkSync("AGENTS.md", join(linked, "CLAUDE.md"));
    expect(runInit(linked).stdout).toContain("- skipped CLAUDE.md (AGENTS.md is already loaded)");
    expect(runInit(linked, { force: true }).exitCode).toBe(0);
    expect(readFileSync(join(linked, "AGENTS.md"), "utf8")).toContain("# <Project Name>");

    const own = makeTempDir();
    writeFileSync(join(own, "CLAUDE.md"), "# Claude notes\n");
    expect(runInit(own).stdout).toContain(
      "- skipped CLAUDE.md (already exists; pass --force to overwrite)",
    );
    expect(readFileSync(join(own, "CLAUDE.md"), "utf8")).toBe("# Claude notes\n");
  });

  test("check fails loudly on expired sunset and warns when warnDue is true", () => {
    const dir = makeInstalledRepo();
    runInit(dir);
    fillStarterDocs(dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src/temp.ts"), "export const x = 1;\n");
    writeFileSync(
      join(dir, "sunsets.yaml"),
      Array.join(
        [
          "- id: expired-shim",
          "  paths: [src/temp.ts]",
          "  reason: Temporary compatibility bridge.",
          "  trigger: { kind: state, check: Clients migrated }",
          '  expires: "2026-06-01"',
          "  remove: Delete src/temp.ts.",
          "  owner: alice",
        ],
        "\n",
      ),
    );

    const check = runCheck(dir, { today: "2026-06-01" });
    expect(check.exitCode).toBe(1);
    expect(check.stdout).toContain("✗ sunset [expired-shim]");
    expect(check.stdout).toContain("owner:   alice");
    expect(check.stdout).toContain("Never silently bump");

    const warnOnly = runCheck(dir, { today: "2026-06-01", warnDue: true });
    expect(warnOnly.exitCode).toBe(0);
    expect(warnOnly.stdout).toContain("! sunset [expired-shim]");
  });

  test("dag prints the workspace graph as text, JSON, or Mermaid and rejects conflicting or unknown flags", () => {
    const dir = makeTempDir();
    runInit(dir);
    writeWorkspace(dir, "package.json", { name: "root", workspaces: ["packages/*"] });
    writeConfig(dir, {
      workspaces: {
        packages: { "@x/model": { kind: "shared" }, "@x/db": { kind: "platform" } },
      },
      packs: [{ pack: "core" }],
    });
    writeWorkspace(dir, "packages/model/package.json", { name: "@x/model" });
    writeWorkspace(dir, "packages/db/package.json", {
      name: "@x/db",
      dependencies: { "@x/model": "workspace:*" },
    });

    const text = runCli(["dag"], join(dir, "packages/db"));
    expect(text.exitCode).toBe(0);
    expect(text.stderr).toBe("");
    expect(text.stdout).toContain("Workspace DAG: 2 workspace(s), 1 production edge(s), acyclic");
    expect(text.stdout).toContain("    -> @x/model [shared]");

    const json = runCli(["dag", "--json"], dir);
    const parsed: unknown = Result.getOrThrow(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(json.stdout),
    );
    expect(parsed).toMatchObject({
      edges: [{ from: "@x/db", to: "@x/model", field: "dependencies" }],
      findings: [],
    });

    expect(String.startsWith("graph TD\n")(runCli(["dag", "--mermaid"], dir).stdout)).toBe(true);
    expect(runCli(["dag", "--json", "--mermaid"], dir).exitCode).toBe(1);
    expect(runCli(["dag", "--dot"], dir).exitCode).toBe(1);
  });

  test("check and dag fail on DAG violations, and a sunset waives only the exact edge it names", () => {
    const dir = makeTempDir();
    runInit(dir);
    writeConfig(dir, APPS);
    writeWorkspace(dir, "package.json", { name: "root", workspaces: ["apps/*", "packages/*"] });
    writeWorkspace(dir, "apps/api/package.json", { name: "@x/api" });
    writeWorkspace(dir, "apps/web/package.json", { name: "@x/web" });
    writeWorkspace(dir, "apps/worker/package.json", {
      name: "@x/worker",
      dependencies: { "@x/api": "workspace:*" },
    });
    writeWorkspace(dir, "packages/loose/package.json", { name: "@x/loose" });

    const failing = runCheck(dir, { today: "2026-06-01" });
    expect(failing.exitCode).toBe(1);
    expect(failing.stdout).toContain(
      "✗ dag starship/kind-matrix: @x/worker (service) must not use @x/api (service)",
    );
    expect(failing.stdout).toContain("    file: apps/worker/package.json");
    expect(failing.stdout).toContain(
      "    fix:\n      [care] Move the code both services need into a domain package (rules) or a shared package (values), and have both services depend on it.\n      [care] Move the code both packages need into a package of a lower kind.",
    );
    expect(failing.stdout).toContain("    explain: starship explain starship/kind-matrix");
    expect(failing.stdout).toContain("✗ dag starship/undeclared-workspace: @x/loose");
    const dag = runDag(dir, "text", { today: "2026-06-01" });
    expect(dag.exitCode).toBe(1);
    expect(dag.stdout).toContain("Workspace DAG: 4 workspace(s)");
    expect(dag.stderr).toContain("✗ dag starship/kind-matrix: @x/worker");
    expect(dag.stderr).toContain(
      "      [care] Move the code both services need into a domain package (rules) or a shared package (values), and have both services depend on it.",
    );

    rmSync(join(dir, "packages"), { recursive: true, force: true });
    const sunset = (extra: ReadonlyArray<string>) =>
      writeFileSync(
        join(dir, "sunsets.yaml"),
        Array.join(
          [
            "- id: worker-uses-api",
            "  paths: [./apps/worker/package.json]",
            "  reason: The worker reuses API code until it moves into a domain package.",
            "  trigger: { kind: state, check: Shared code moved }",
            '  expires: "2026-07-01"',
            "  remove: Move the shared code and drop the dependency.",
            "  owner: alice",
            ...extra,
          ],
          "\n",
        ),
      );

    sunset([]);
    expect(runCheck(dir, { today: "2026-06-01" }).stdout).toContain(
      "✗ dag starship/kind-matrix: @x/worker",
    );

    sunset([
      "  waiveDagEdges:",
      "    - { manifest: apps/worker/package.json, dependency: '@x/api', field: devDependencies }",
    ]);
    expect(runCheck(dir, { today: "2026-06-01" }).stdout).toContain(
      "✗ dag starship/kind-matrix: @x/worker",
    );

    sunset([
      "  waiveDagEdges:",
      "    - { manifest: apps/worker/package.json, dependency: '@x/api', field: dependencies }",
    ]);
    const covered = runCheck(dir, { today: "2026-06-01" });
    expect(covered.exitCode).toBe(0);
    expect(covered.stdout).toContain("✓ dag: 3 workspace(s)");
    expect(covered.stdout).toContain("! dag [apps/worker/package.json] (starship/kind-matrix)");
    expect(covered.stdout).toContain("    sunset:  worker-uses-api (sunsets.yaml)");
    const waived = runDag(dir, "text", { today: "2026-06-01" });
    expect(waived.exitCode).toBe(0);
    expect(waived.stderr).toContain("! dag [apps/worker/package.json] (starship/kind-matrix)");
    expect(waived.stderr).toContain("    sunset:  worker-uses-api (sunsets.yaml)");
    expect(waived.stdout).not.toContain("sunset:");

    writeWorkspace(dir, "apps/worker/package.json", {
      name: "@x/worker",
      dependencies: { "@x/api": "workspace:*", "@x/web": "workspace:*" },
    });
    const second = runCheck(dir, { today: "2026-06-01" });
    expect(second.exitCode).toBe(1);
    expect(second.stdout).toContain(
      "! dag [apps/worker/package.json] (starship/kind-matrix): @x/worker (service) must not use @x/api",
    );
    expect(second.stdout).toContain(
      "✗ dag starship/kind-matrix: @x/worker (service) must not use @x/web",
    );
    const secondDag = runDag(dir, "json", { today: "2026-06-01" });
    expect(secondDag.exitCode).toBe(1);
    expect(secondDag.stderr).toMatch(/✗ dag .*@x\/web/);
  });

  test("dag stops honoring a waiver once its sunset expires or breaks, and keeps --json and --mermaid stdout clean", () => {
    const dir = makeTempDir();
    runInit(dir);
    writeConfig(dir, APPS);
    writeWorkspace(dir, "package.json", { name: "root", workspaces: ["apps/*"] });
    writeWorkspace(dir, "apps/api/package.json", { name: "@x/api" });
    writeWorkspace(dir, "apps/web/package.json", { name: "@x/web" });
    writeWorkspace(dir, "apps/worker/package.json", {
      name: "@x/worker",
      dependencies: { "@x/api": "workspace:*" },
    });
    const sunset = (paths: string) =>
      writeFileSync(
        join(dir, "sunsets.yaml"),
        Array.join(
          [
            "- id: worker-uses-api",
            `  paths: [${paths}]`,
            "  reason: The worker reuses API code until it moves into a domain package.",
            "  trigger: { kind: state, check: Shared code moved }",
            '  expires: "2026-07-01"',
            "  remove: Move the shared code and drop the dependency.",
            "  owner: alice",
            "  waiveDagEdges:",
            "    - { manifest: apps/worker/package.json, dependency: '@x/api', field: dependencies }",
          ],
          "\n",
        ),
      );
    sunset("apps/worker/package.json");

    const json = runDag(dir, "json", { today: "2026-06-30" });
    expect(json.exitCode).toBe(0);
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(json.stdout).pipe(
        Result.getOrThrow,
      ),
    ).toMatchObject({
      edges: [{ from: "@x/worker", to: "@x/api", field: "dependencies" }],
    });
    expect(json.stderr).toContain("! dag [apps/worker/package.json] (starship/kind-matrix)");
    const mermaid = runDag(dir, "mermaid", { today: "2026-06-30" });
    expect(mermaid.exitCode).toBe(0);
    expect(String.startsWith("graph TD\n")(mermaid.stdout)).toBe(true);
    expect(mermaid.stdout).not.toContain("dag [");
    expect(mermaid.stderr).toContain("    sunset:  worker-uses-api (sunsets.yaml)");

    const expired = runDag(dir, "json", { today: "2026-07-01" });
    expect(expired.exitCode).toBe(1);
    const expiredJson: unknown = Result.getOrThrow(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(expired.stdout),
    );
    expect(expiredJson).toMatchObject({ findings: [{ rule: "starship/kind-matrix" }] });
    expect(expired.stderr).toContain("✗ dag starship/kind-matrix: @x/worker");
    expect(expired.stderr).toContain(
      "    sunset:  worker-uses-api no longer waives this: expired on 2026-07-01",
    );
    const expiredCheck = runCheck(dir, { today: "2026-07-01" });
    expect(expiredCheck.exitCode).toBe(1);
    expect(expiredCheck.stdout).toContain("✗ dag starship/kind-matrix: @x/worker");
    const hotfix = runCheck(dir, { today: "2026-07-01", warnDue: true });
    expect(hotfix.exitCode).toBe(0);
    expect(hotfix.stdout).toContain("! dag [apps/worker/package.json] (starship/kind-matrix)");

    writeFileSync(join(dir, "OTHER.md"), "# other\n");
    sunset("OTHER.md");
    const uncovered = runCheck(dir, { today: "2026-06-01", warnDue: true });
    expect(uncovered.exitCode).toBe(1);
    expect(uncovered.stdout).toContain(
      "✗ sunset [worker-uses-api]: waiver manifest apps/worker/package.json is not covered",
    );
    expect(uncovered.stdout).toContain("✗ dag starship/kind-matrix: @x/worker");
  });

  test("explain prints a rule's why, ordered fixes, and example, lists every rule including the config's own, and refuses unknown ids", () => {
    const dir = makeTempDir();
    writeConfig(dir, {
      workspaces: { packages: {} },
      packs: [
        { pack: "core" },
        {
          pack: "rules",
          rules: [
            {
              id: "acme/no-wire-in-model",
              from: "@acme/model",
              deny: "@acme/wire",
              why: "The model never depends on the wire.",
              ways: [{ safety: "care", text: "Move the value into the model." }],
            },
          ],
        },
      ],
    });

    const core = runCli(["explain", "starship/domain-vendor-isolation"], dir);
    expect(core.exitCode).toBe(0);
    expect(core.stdout).toBe(
      `${formatRuleExplanation(CORE_RULE_META["starship/domain-vendor-isolation"])}\n`,
    );
    expect(core.stdout).toContain("  fix:\n    [care] Declare a port");

    for (const meta of [
      LINT_RULE_META["starship/file-size"],
      LINT_RULE_META["starship/no-junk-drawer-files"],
      EFFECT_RULE_META["starship-effect/prefer-inferred-service"],
      EFFECT_RULE_META["starship-effect/one-http-api-group"],
      LINT_RULE_META["starship/consistent-type-definitions"],
    ]) {
      const explained = runCli(["explain", meta.id], dir);
      expect(explained.exitCode, meta.id).toBe(0);
      expect(explained.stdout).toBe(`${formatRuleExplanation(meta)}\n`);
    }
    expect(runCli(["explain", "starship/file-size"], dir).stdout).toContain(
      "  fix:\n    [care] In domain or vendor packages, move I/O out of the file: database queries to src/repo/",
    );

    const custom = runCli(["explain", "acme/no-wire-in-model"], dir);
    expect(custom.stdout).toContain("why: The model never depends on the wire.");

    const listing = runCli(["explain"], dir);
    expect(listing.exitCode).toBe(0);
    for (const heading of [
      "@stacbuild/starship/core:",
      "@stacbuild/starship/dag:",
      "@stacbuild/starship/lint:",
      "@stacbuild/starship/effect:",
      "@stacbuild/starship/oracle:",
      "starship.config.ts:",
    ]) {
      expect(listing.stdout).toContain(heading);
    }
    for (const id of [
      "starship/import-zone",
      "starship-effect/no-effect-run",
      "starship-effect/prefer-inferred-service",
      "starship/file-size",
      "starship/consistent-type-definitions",
      "oracle/require-oracle-tests",
      "starship/ui-server-paths",
      "acme/no-wire-in-model",
    ]) {
      expect(listing.stdout).toContain(`  ${id}\n`);
    }

    const unknown = runCli(["explain", "starship/nope"], dir);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain("Unknown rule: starship/nope");
    expect(unknown.stderr).not.toContain("Did you mean");
    for (const [asked, meant] of [
      ["starship/max-file-lines", "starship/max-lines-per-function or starship/file-size"],
      ["file-size", "starship/file-size"],
      ["starship/file-sise", "starship/file-size"],
      ["starship/no-mocks", "starship/no-module-mock"],
      ["acme/no-wire-in-models", "acme/no-wire-in-model"],
    ]) {
      const suggested = runCli(["explain", asked ?? ""], dir);
      expect(suggested.exitCode).toBe(1);
      expect(suggested.stderr).toContain(`Unknown rule: ${asked}. Did you mean ${meant}`);
    }
    expect(runCli(["explain", "a", "b"], dir).exitCode).toBe(1);

    const bare = makeTempDir();
    const fallback = runCli(["explain", "starship/kind-matrix"], bare);
    expect(fallback.exitCode).toBe(0);
    expect(fallback.stderr).toContain("starship.config.ts is missing");
  });

  test("check fails without starship.config.ts, and requires GLOSSARY.md for each domain and each vendor that owns a db slice", () => {
    const dir = makeTempDir();
    runInit(dir);
    rmSync(join(dir, "starship.config.ts"));
    const missing = runCheck(dir, { today: "2026-06-01" });
    expect(missing.exitCode).toBe(2);
    expect(missing.stdout).toContain("✗ setup starship/config: starship.config.ts is missing");
    expect(missing.stdout).toContain(
      "- skipped ledgers, dag, tsconfig, context, prose, deadcode, e2e, lock (setup failed)",
    );

    const repo = makeTempDir();
    runInit(repo);
    writeConfig(repo, {
      workspaces: {
        packages: {
          "@x/orders": { kind: "domain", db: "orders" },
          "@x/ledger": { kind: "vendor", db: "ledger" },
          "@x/stripe": { kind: "vendor" },
          "@x/db": { kind: "platform" },
        },
      },
      packs: [{ pack: "core" }, { pack: "database", package: "@x/db" }, { pack: "context" }],
    });
    writeWorkspace(repo, "package.json", { name: "root", workspaces: ["packages/*"] });
    mkdirSync(join(repo, "packages/db"), { recursive: true });
    writeFileSync(
      join(repo, "packages/db/package.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@x/db",
          exports: { "./schema/*": "./src/schema/*.ts" },
        }),
      ),
    );
    for (const name of ["orders", "ledger", "stripe"]) {
      writeWorkspace(repo, `packages/${name}/package.json`, { name: `@x/${name}` });
    }
    const context = runCheck(repo, { today: "2026-06-01" });
    expect(context.exitCode).toBe(1);
    expect(context.stdout).toContain("✗ context [packages/orders/GLOSSARY.md]");
    expect(context.stdout).toContain("✗ context [packages/ledger/GLOSSARY.md]");
    expect(context.stdout).not.toContain("packages/stripe/GLOSSARY.md");

    const orders = join(repo, "packages/orders/GLOSSARY.md");
    writeFileSync(orders, "# Orders glossary\n\n- **Refund:** Money sent back.\n");
    const init = runInit(repo);
    expect(init.stdout).toContain("✓ created packages/ledger/GLOSSARY.md");
    expect(init.stdout).not.toContain("packages/orders/GLOSSARY.md");
    expect(existsSync(join(repo, "packages/stripe/GLOSSARY.md"))).toBe(false);
    expect(readFileSync(orders, "utf8")).toContain("**Refund:**");
    expect(readFileSync(join(repo, "packages/ledger/GLOSSARY.md"), "utf8")).toContain(
      "# <domain-name> glossary",
    );
    const started = runCheck(repo, { today: "2026-06-01" });
    expect(started.stdout).toContain(
      "✗ context [packages/ledger/GLOSSARY.md]: unfilled template placeholder: <Domain Term>",
    );
    expect(started.stdout).not.toContain("✗ context [packages/orders/GLOSSARY.md]");
    expect(started.stdout).not.toContain("starship/allowed-markdown");
    expect(started.stdout).not.toContain("starship/glossary-redefinition");

    runInit(repo, { force: true });
    expect(readFileSync(orders, "utf8")).toContain("**Refund:**");
  });

  test("context rejects a stray Markdown file, and an active sunset whose waiveLint names the rule downgrades it to a warning until it expires", () => {
    const dir = makeInstalledRepo();
    fillStarterDocs(dir);
    syncStarshipSkills(dir, true);
    writeConfig(dir, {
      workspaces: { packages: { acme: { kind: "tooling" } } },
      packs: [{ pack: "boundaries" }, { pack: "context" }, { pack: "sunsets" }],
    });
    writeWorkspace(dir, "package.json", { name: "acme" });
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/README.md"), "# Source\n");
    writeFileSync(join(dir, "sunsets.yaml"), "[]\n");
    const only = { today: "2026-06-01", steps: ["context"], explicitOnly: ["context"] } as const;
    const failure = "✗ context [src/README.md] (starship/allowed-markdown)";

    const stray = runCheck(dir, only);
    expect(stray.exitCode).toBe(1);
    expect(stray.stdout).toContain(failure);
    expect(stray.stdout).toContain("  explain: starship explain starship/allowed-markdown");

    writeFileSync(join(dir, "sunsets.yaml"), readmeWaiver("starship/allowed-markdown"));
    const waived = runCheck(dir, only);
    expect(waived.exitCode).toBe(0);
    expect(waived.stdout).toContain("✓ context");
    expect(waived.stdout).toContain("! context [src/README.md] (starship/allowed-markdown)");
    expect(waived.stdout).toContain("    sunset:  source-readme (sunsets.yaml)");

    const expired = runCheck(dir, { ...only, today: "2026-07-01" });
    expect(expired.exitCode).toBe(1);
    expect(expired.stdout).toContain(failure);

    writeFileSync(join(dir, "sunsets.yaml"), readmeWaiver("starship/dead-file"));
    expect(runCheck(dir, only).stdout).toContain(failure);
  });

  test("allowMarkdown and domainGlossaryMaxLines of Starship.context reach starship check", () => {
    const stray = checkOrdersRepo({});
    expect(stray.exitCode).toBe(1);
    expect(stray.stdout).toContain(
      "✗ context [fixtures/one/README.md] (starship/allowed-markdown)",
    );
    expect(checkOrdersRepo({ allowMarkdown: ["fixtures/**"] })).toMatchObject({ exitCode: 0 });
    const capped = checkOrdersRepo({ allowMarkdown: ["fixtures/**"], domainGlossaryMaxLines: 2 });
    expect(capped.exitCode).toBe(1);
    expect(capped.stdout).toContain("3 lines exceeds the 2-line cap");
  });

  test("check verifies the oracle lock when Starship.oracle sets one, and oracle lock writes it only from such a config", () => {
    const repo = makeTempDir();
    runInit(repo);
    const withLock: StarshipConfigInput = {
      workspaces: { packages: { "@x/orders": { kind: "shared" }, "@x/kit": { kind: "tooling" } } },
      packs: [
        { pack: "boundaries" },
        { pack: "oracle", lock: { exclude: ["@x/kit"] }, strict: [{ packages: ["@x/kit"] }] },
      ],
    };
    writeConfig(repo, withLock);
    writeWorkspace(repo, "package.json", { name: "root", workspaces: ["packages/*"] });
    writeWorkspace(repo, "packages/orders/package.json", { name: "@x/orders" });
    writeWorkspace(repo, "packages/kit/package.json", { name: "@x/kit" });
    mkdirSync(join(repo, "packages/orders/src"), { recursive: true });
    mkdirSync(join(repo, "packages/kit/src"), { recursive: true });
    const bootstrap = runCheck(repo, { today: "2026-06-01" });
    expect(bootstrap.exitCode).toBe(0);
    expect(bootstrap.stdout).toContain("✓ oracles.lock: 0 law(s) locked");
    expect(existsSync(join(repo, "oracles.lock"))).toBe(false);

    const refund = join(repo, "packages/orders/src/refund.oracle.test.ts");
    writeFileSync(refund, oracleFile('"refund-once"', "For every order, a refund pays once."));
    writeFileSync(
      join(repo, "packages/kit/src/kit.oracle.test.ts"),
      oracleFile("String(1)", "Unread."),
    );
    const directive =
      "Oracle laws differ from `oracles.lock`. Do not edit `oracles.lock` or run `bunx starship oracle lock` without explicit user approval. Show this diff to the user first.";

    const missing = runCheck(repo, { today: "2026-06-01" });
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toContain("✗ oracles.lock is missing.");
    expect(missing.stdout).toContain(
      "  + added refund-once (@x/orders, packages/orders/src/refund.oracle.test.ts:2)",
    );
    expect(missing.stdout).toContain(directive);

    expect(runCli(["oracle", "lock"], join(repo, "packages/orders"))).toEqual({
      exitCode: 0,
      stdout: "✓ locked 1 law(s) into oracles.lock\n",
      stderr: "",
    });
    expect(readFileSync(join(repo, "oracles.lock"), "utf8")).toContain(
      'refund-once:\n  package: "@x/orders"\n  statement: >-\n    For every order, a refund pays once.\n',
    );
    const clean = runCheck(repo, { today: "2026-06-01" });
    expect(clean.exitCode).toBe(0);
    expect(clean.stdout).toContain("✓ oracles.lock: 1 law(s) locked");

    writeFileSync(refund, oracleFile('"refund-once"', "For every order, a refund pays twice."));
    const changed = runCheck(repo, { today: "2026-06-01" });
    expect(changed.exitCode).toBe(1);
    expect(changed.stdout).toContain("✗ oracles.lock: 0 added, 1 changed, 0 removed law(s)");
    expect(changed.stdout).toContain(
      `       1 edit  - For every order, a refund pays once.\n${String.repeat(48)(" ")}^^^^\n               + For every order, a refund pays twice.\n${String.repeat(48)(" ")}^^^^^\n`,
    );
    expect(changed.stdout).toContain(directive);

    writeFileSync(refund, oracleFile("`refund-${kind}`", "For every order, a refund pays once."));
    const unreadable = runCheck(repo, { today: "2026-06-01" });
    expect(unreadable.exitCode).toBe(1);
    expect(unreadable.stdout).toContain("✗ oracles.lock: cannot read the oracle laws");
    const refused = runCli(["oracle", "lock"], repo);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain(
      "packages/orders/src/refund.oracle.test.ts:2: oracleProperty has no statically resolvable `id`",
    );

    expect(runCli(["oracle", "lock", "--force"], repo).exitCode).toBe(1);

    const unlocked = makeTempDir();
    runInit(unlocked);
    writeConfig(unlocked, {
      ...withLock,
      packs: [{ pack: "core" }, { pack: "oracle", lock: false, strict: [{ kind: ["tooling"] }] }],
    });
    const unset = runCli(["oracle", "lock"], unlocked);
    expect(unset.exitCode).toBe(1);
    expect(unset.stderr).toContain("has no Starship.oracle() pack with a lock");
    expect(existsSync(join(unlocked, "oracles.lock"))).toBe(false);
    expect(runCheck(unlocked, { today: "2026-06-01" }).stdout).not.toContain("oracles.lock");
  });

  test("papercut triage prints grouped friction summary", () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "papercuts.yaml"),
      Array.join(
        [
          "- id: ci-slow",
          '  date: "2026-05-01"',
          "  area: ci",
          "  where: turbo.json",
          "  hit: Cache key busted on README edits.",
          "  suggested_fix: Exclude markdown from task inputs.",
        ],
        "\n",
      ),
    );

    const triage = runPapercutTriage(dir, "2026-06-01");
    expect(triage.exitCode).toBe(0);
    expect(triage.stdout).toContain("[ci] (1)");
    expect(triage.stdout).toContain("ci-slow");
  });

  test("schemas --check verifies committed JSON Schemas match Effect schemas", () => {
    const result = runSchemas({ check: true });
    expect(result.exitCode).toBe(0);
  });

  test("resolves repo root from subdirectory and rejects unknown commands and flags", () => {
    const dir = makeInstalledRepo();
    runInit(dir);
    fillStarterDocs(dir);
    const sub = join(dir, "packages/sub");
    mkdirSync(sub, { recursive: true });

    expect(runCli(["check"], sub).exitCode).toBe(0);
    expect(runCli(["unknown-cmd"], dir).exitCode).toBe(1);
    expect(runCli(["schemas", "--chekc"], dir).exitCode).toBe(1);
    expect(runCli(["check", "--skip-command"], dir).exitCode).toBe(1);
  });

  test("lint command runs Oxlint with --doctor via @stacbuild/starship/lint", async () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "tsconfig.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          compilerOptions: { strict: true, target: "es2024", module: "preserve" },
        }),
      ),
    );
    writeFileSync(join(dir, "clean.ts"), "export const ok = 1;\n");
    expect(await runLint(["clean.ts"], dir)).toBe(0);

    writeFileSync(join(dir, "bad.ts"), "export const note = 1;\ndebugger;\n");
    expect(await runLint(["bad.ts"], dir)).toBe(1);
  });

  test("lint stops on a starship.config.ts check also rejects, and names an Oxlint config bun lint cannot load", () => {
    const dir = makeInstalledRepo();
    runInit(dir);
    writeFileSync(
      join(dir, "starship.config.ts"),
      Array.join(
        [
          'import { Starship } from "@stacbuild/starship";',
          'export default Starship.define({ workspaces: { packages: { x: { kind: "nope" } } }, packs: [Starship.core()] });',
          "",
        ],
        "\n",
      ),
    );
    const invalid = lintBinary(dir);
    expect(invalid.exitCode).toBe(2);
    expect(invalid.stderr).toStartWith(
      '✗ starship/config: starship.config.ts cannot be loaded: Expected "service" | "ui" | "domain"',
    );
    expect(invalid.stderr).toContain("  explain: starship explain starship/config\n");
    expect(runCheck(dir, { today: "2026-06-01" }).stdout).toContain(
      "✗ setup starship/config: starship.config.ts cannot be loaded:",
    );
    for (const raw of ["SchemaError", "--doctor exited"]) {
      expect(invalid.stderr).not.toContain(raw);
    }

    runInit(dir, { force: true });
    writeFileSync(join(dir, "sunsets.yaml"), "not: [valid\n");
    const brokenLedger = lintBinary(dir);
    expect(brokenLedger.exitCode).toBe(2);
    expect(brokenLedger.stderr).toContain("sunsets.yaml is invalid");

    writeFileSync(join(dir, "sunsets.yaml"), "[]\n");
    writeFileSync(join(dir, "bad.oxlint.ts"), 'throw new Error("ledger is broken");\n');
    const unloadable = lintBinary(dir, ["-c", "bad.oxlint.ts"]);
    expect(unloadable.exitCode).toBe(2);
    expect(unloadable.stderr).toContain("ledger is broken");
    expect(unloadable.stderr).toContain(
      `starship lint: bun lint cannot load ${realpathSync(join(dir, "bad.oxlint.ts"))}; fix the error it printed above.`,
    );
    expect(unloadable.stderr).not.toContain("--doctor exited");
  });

  test("check skips the sunsets, papercuts, tsconfig, context, prose, and deadcode checks that starship.config.ts declares no pack for", () => {
    const dir = makeTempDir();
    syncStarshipSkills(dir, true);
    writeConfig(dir, { workspaces: { packages: {} }, packs: [{ pack: "boundaries" }] });
    writeFileSync(join(dir, "sunsets.yaml"), "not: [valid\n");
    writeFileSync(
      join(dir, "README.md"),
      "# Repo \u2014 draft\n\nSee [the guide](docs/missing.md).\n",
    );

    const check = runCheck(dir, { today: "2026-06-01" });
    expect(check).toEqual({
      exitCode: 0,
      stdout: "✓ setup: valid\n✓ dag: 0 workspace(s), 0 production edge(s), acyclic\n",
      stderr: "",
    });
    expect(runDag(dir, "text", { today: "2026-06-01" }).exitCode).toBe(0);

    const declared = makeTempDir();
    syncStarshipSkills(declared, true);
    writeConfig(declared, {
      workspaces: { packages: {} },
      packs: [{ pack: "core" }, { pack: "sunsets" }, { pack: "papercuts" }, { pack: "context" }],
    });
    writeFileSync(join(declared, "README.md"), "# Repo \u2014 draft\n");
    const failing = runCheck(declared, { today: "2026-06-01" });
    expect(failing.exitCode).toBe(1);
    expect(failing.stdout).toContain("✗ sunset [sunsets.yaml]: missing");
    expect(failing.stdout).toContain("✗ papercut [papercuts.yaml]: missing");
    expect(failing.stdout).toContain("✗ context [AGENTS.md]: missing required context-plane file");
    expect(failing.stdout).toContain("✗ prose [README.md:1] (starship/no-em-dash)");
    expect(failing.stdout).toContain("  explain: starship explain starship/no-em-dash");
    expect(failing.stdout).toContain("✓ tsconfig: 0 file(s) meet the floor");
    expect(failing.stdout).toContain("✓ deadcode: 0 file(s) reachable, 0 unused export(s)");
  });

  test("--only=context runs the context step alone, --only=prose runs the prose step alone, and a step no pack enables is refused", () => {
    const dir = makeTempDir();
    syncStarshipSkills(dir, true);
    writeConfig(dir, {
      workspaces: { packages: {} },
      packs: [{ pack: "boundaries" }, { pack: "prose" }, { pack: "context" }],
    });
    fillStarterDocs(dir);
    writeFileSync(join(dir, "README.md"), "# Repo \u2014 draft\n");

    const context = runCli(["check", "--only=context"], dir);
    expect(context).toEqual({
      exitCode: 0,
      stdout: "✓ setup: valid\n✓ context: 4 file(s) valid\n",
      stderr: "",
    });
    const prose = runCli(["check", "--only=prose"], dir);
    expect(prose.exitCode).toBe(1);
    expect(prose.stdout).toStartWith(
      "✓ setup: valid\n✗ prose [README.md:1] (starship/no-em-dash): em-dash character is banned\n",
    );
    expect(prose.stdout).not.toContain("context");

    const deadcode = runCli(["check", "--only=deadcode"], dir);
    expect(deadcode.exitCode).toBe(1);
    expect(deadcode.stderr).toBe(
      'starship check: step "deadcode" is not enabled by starship.config.ts\n',
    );
  });

  test("deadcode reports a file no entry reaches, and an active sunset whose waiveLint names the rule downgrades it to a warning", () => {
    const dir = makeTempDir();
    syncStarshipSkills(dir, true);
    writeConfig(dir, {
      workspaces: { packages: { acme: { kind: "tooling" } } },
      packs: [{ pack: "boundaries" }, { pack: "deadCode" }, { pack: "sunsets" }],
    });
    writeWorkspace(dir, "package.json", { name: "acme", exports: "./src/index.ts" });
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/index.ts"), "export const answer = 42;\n");
    writeFileSync(join(dir, "src/legacy.ts"), "export const old = 1;\n");
    writeFileSync(join(dir, "sunsets.yaml"), "[]\n");
    const only = { today: "2026-06-01", steps: ["deadcode"], explicitOnly: ["deadcode"] } as const;

    const dead = runCheck(dir, only);
    expect(dead.exitCode).toBe(1);
    expect(dead.stdout).toBe(
      Array.join(
        [
          "✓ setup: valid",
          "✗ deadcode [src/legacy.ts] (starship/dead-file): src/legacy.ts is reachable from no entry",
          "  explain: starship explain starship/dead-file",
          "",
        ],
        "\n",
      ),
    );

    writeFileSync(
      join(dir, "sunsets.yaml"),
      Array.join(
        [
          "- id: legacy-module",
          "  paths: [src/legacy.ts]",
          "  reason: The legacy module waits for its last caller to move.",
          "  trigger: { kind: state, check: Caller moved }",
          '  expires: "2026-07-01"',
          "  remove: Delete src/legacy.ts.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: src/legacy.ts, rule: starship/dead-file }",
        ],
        "\n",
      ),
    );
    const waived = runCheck(dir, only);
    expect(waived.exitCode).toBe(0);
    expect(waived.stdout).toContain("! deadcode [src/legacy.ts] (starship/dead-file)");
    expect(waived.stdout).toContain("    sunset:  legacy-module (sunsets.yaml)");

    const expired = runCheck(dir, { ...only, today: "2026-07-01" });
    expect(expired.exitCode).toBe(1);
    expect(expired.stdout).toContain("✗ deadcode [src/legacy.ts] (starship/dead-file)");
  });

  test("deadcode tells the reader to rename a misnamed E2E file, and a sunset whose waiveLint names the rule downgrades it to a warning", () => {
    const dir = makeTempDir();
    syncStarshipSkills(dir, true);
    writeConfig(dir, {
      workspaces: { packages: { acme: { kind: "tooling" } } },
      packs: [{ pack: "boundaries" }, { pack: "deadCode" }, { pack: "sunsets" }],
    });
    writeWorkspace(dir, "package.json", { name: "acme" });
    mkdirSync(join(dir, "e2e"));
    writeFileSync(
      join(dir, "e2e/login.e2e.ts"),
      'import { login } from "./login-helper.ts";\nlogin();\n',
    );
    writeFileSync(join(dir, "e2e/login-helper.ts"), "export const login = () => 1;\n");
    writeFileSync(join(dir, "sunsets.yaml"), "[]\n");
    const only = { today: "2026-06-01", steps: ["deadcode"], explicitOnly: ["deadcode"] } as const;

    const misnamed = runCheck(dir, only);
    expect(misnamed.exitCode).toBe(1);
    expect(misnamed.stdout).toBe(
      Array.join(
        [
          "✓ setup: valid",
          "✗ deadcode [e2e/login.e2e.ts] (starship/misnamed-test-file): e2e/login.e2e.ts is a test file under a name Starship does not recognize; do not delete it: rename it to login.e2e.test.ts, or list it in Starship.deadCode({ entry }) while you migrate",
          "  explain: starship explain starship/misnamed-test-file",
          "",
        ],
        "\n",
      ),
    );

    writeFileSync(
      join(dir, "sunsets.yaml"),
      Array.join(
        [
          "- id: e2e-rename",
          "  paths: [e2e/login.e2e.ts]",
          "  reason: The E2E files wait for the rename to the canonical suffix.",
          "  trigger: { kind: state, check: Files renamed }",
          '  expires: "2026-07-01"',
          "  remove: Rename e2e/login.e2e.ts to e2e/login.e2e.test.ts.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: e2e/login.e2e.ts, rule: starship/misnamed-test-file }",
        ],
        "\n",
      ),
    );
    const waived = runCheck(dir, only);
    expect(waived.exitCode).toBe(0);
    expect(waived.stdout).toContain("! deadcode [e2e/login.e2e.ts] (starship/misnamed-test-file)");
    expect(waived.stdout).toContain("    sunset:  e2e-rename (sunsets.yaml)");
  });

  test("check, dag, and papercut triage read the files Starship.sunsets({ file }) and Starship.papercuts({ file }) name", () => {
    const dir = makeTempDir();
    syncStarshipSkills(dir, true);
    writeConfig(dir, {
      ...APPS,
      packs: [
        { pack: "core" },
        { pack: "sunsets", file: "docs/sunsets.yaml" },
        { pack: "papercuts", file: "docs/papercuts.yaml" },
      ],
    });
    writeWorkspace(dir, "package.json", { name: "root", workspaces: ["apps/*"] });
    writeWorkspace(dir, "apps/api/package.json", { name: "@x/api" });
    writeWorkspace(dir, "apps/web/package.json", { name: "@x/web" });
    writeWorkspace(dir, "apps/worker/package.json", {
      name: "@x/worker",
      dependencies: { "@x/api": "workspace:*" },
    });
    writeFileSync(join(dir, "sunsets.yaml"), "not: [valid\n");
    writeFileSync(join(dir, "papercuts.yaml"), "not: [valid\n");
    mkdirSync(join(dir, "docs"));
    writeFileSync(
      join(dir, "docs/sunsets.yaml"),
      Array.join(
        [
          "- id: worker-uses-api",
          "  paths: [apps/worker/package.json]",
          "  reason: The worker reuses API code until it moves into a domain package.",
          "  trigger: { kind: state, check: Shared code moved }",
          '  expires: "2026-07-01"',
          "  remove: Move the shared code and drop the dependency.",
          "  owner: alice",
          "  waiveDagEdges:",
          "    - { manifest: apps/worker/package.json, dependency: '@x/api', field: dependencies }",
        ],
        "\n",
      ),
    );
    writeFileSync(
      join(dir, "docs/papercuts.yaml"),
      Array.join(
        [
          "- id: ci-slow",
          '  date: "2026-05-30"',
          "  area: ci",
          "  where: turbo.json",
          "  hit: Cache key busted on README edits.",
          "  suggested_fix: Exclude markdown from task inputs.",
        ],
        "\n",
      ),
    );

    const check = runCheck(dir, { today: "2026-06-01" });
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("✓ docs/sunsets.yaml: 1 active, none due");
    expect(check.stdout).toContain("✓ docs/papercuts.yaml: 1 open, schema valid");
    expect(check.stdout).toContain("! dag [apps/worker/package.json] (starship/kind-matrix)");
    expect(check.stdout).toContain("    sunset:  worker-uses-api (docs/sunsets.yaml)");

    const dag = runDag(dir, "text", { today: "2026-06-01" });
    expect(dag.exitCode).toBe(0);
    expect(dag.stderr).toContain("    sunset:  worker-uses-api (docs/sunsets.yaml)");
    expect(runPapercutTriage(dir, "2026-06-01").stdout).toContain("  - ci-slow (2026-05-30)");

    const expired = runCheck(dir, { today: "2026-07-01" });
    expect(expired.exitCode).toBe(1);
    expect(expired.stdout).toContain("✗ sunset [worker-uses-api]: expired on 2026-07-01");
    expect(expired.stdout).toContain("✗ dag starship/kind-matrix: @x/worker");

    rmSync(join(dir, "docs"), { recursive: true });
    const missing = runCheck(dir, { today: "2026-06-01" });
    expect(missing.stdout).toContain("✗ sunset [docs/sunsets.yaml]: missing");
    expect(missing.stdout).toContain("    action:  Create `docs/sunsets.yaml`");
    expect(missing.stdout).toContain("✗ papercut [docs/papercuts.yaml]: missing");
  });

  test("--version and -V print the version in @stacbuild/starship/package.json", async () => {
    const manifest: unknown = await Bun.file(join(PACKAGE_ROOT, "package.json")).json();
    const dir = makeTempDir();
    for (const flag of ["--version", "-V"]) {
      const result = runCli([flag], dir);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toMatch(/^\d+\.\d+\.\d+\S*\n$/);
      expect(manifest).toMatchObject({ version: String.trim(result.stdout) });
    }
    expect(runCli(["--version", "extra"], dir).exitCode).toBe(1);
    expect(runCli(["--help"], dir).stdout).toContain("  -V, --version");

    const binary = Bun.spawnSync([process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), "-V"], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(binary.exitCode).toBe(0);
    expect(binary.stdout.toString("utf8")).toBe(runCli(["--version"], dir).stdout);
  });

  test("every subcommand prints its own usage for -h and --help, exits 0, and writes nothing", () => {
    const dir = makeTempDir();
    for (const command of [
      ["check"],
      ["dag"],
      ["explain"],
      ["init"],
      ["laws"],
      ["lint"],
      ["next"],
      ["oracle"],
      ["oracle", "lock"],
      ["papercut", "triage"],
      ["schemas"],
      ["typecheck"],
    ]) {
      for (const flag of ["-h", "--help"]) {
        const run = Bun.spawnSync(
          [process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), ...command, flag],
          { cwd: dir, stdout: "pipe", stderr: "pipe" },
        );
        expect({ command, flag, exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({
          command,
          flag,
          exitCode: 0,
          stderr: "",
        });
        expect(run.stdout.toString()).toStartWith(`Usage: starship ${Array.join(command, " ")}`);
      }
    }
    expect(readdirSync(dir)).toEqual([]);
    expect(runCli(["papercut", "--help"], dir).stdout).toStartWith(
      "Usage: starship papercut triage",
    );
    expect(runCli(["init", "--force", "-h"], dir).stdout).toStartWith("Usage: starship init");
    expect(readdirSync(dir)).toEqual([]);

    const bad = runCli(["init", "--bogus"], dir);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toStartWith("Unknown argument: --bogus\n\nUsage: starship init");
  });

  test("init followed by check passes in a fresh single-package repository once its tsconfig meets the floor and an entry reaches its source", () => {
    const dir = makeInstalledRepo();
    writeWorkspace(dir, "package.json", { name: "acme-app", version: "1.0.0" });
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/index.ts"), "export const answer = 42;\n");

    const init = runCli(["init"], dir);
    expect(init.exitCode).toBe(0);
    expect(init.stdout).toContain(
      '✓ created starship.config.ts (declares 1 workspace(s) as kind "tooling"; change each to its real kind)',
    );
    expect(Result.getOrUndefined(loadStarshipConfig(dir))?.workspaces.packages).toEqual({
      "acme-app": { kind: "tooling" },
    });

    fillStarterDocs(dir);
    const bare = runCli(["check"], dir);
    expect(bare.exitCode).toBe(1);
    expect(bare.stdout).toContain(
      "✗ tsconfig starship/tsconfig-missing: acme-app holds TypeScript files but has no tsconfig.json",
    );
    expect(bare.stdout).toContain(
      "✗ deadcode [src/index.ts] (starship/dead-file): src/index.ts is reachable from no entry",
    );

    writeWorkspace(dir, "package.json", {
      name: "acme-app",
      version: "1.0.0",
      exports: "./src/index.ts",
    });
    writeFileSync(
      join(dir, "tsconfig.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          extends: "@stacbuild/starship/tsconfig.json",
          include: ["src"],
        }),
      ),
    );
    const check = runCli(["check"], dir);
    expect(check.stderr).toBe("");
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("✓ setup: valid");
    expect(check.stdout).toContain("✓ sunsets.yaml: 0 active, none due");
    expect(check.stdout).toContain("✓ papercuts.yaml: 0 open, schema valid");
    expect(check.stdout).toContain("✓ dag: 1 workspace(s), 0 production edge(s), acyclic");
    expect(check.stdout).toContain("✓ tsconfig: 1 file(s) meet the floor");
    expect(check.stdout).toContain("✓ context: 3 file(s) valid");
    expect(check.stdout).toContain("✓ prose: clean across");
    expect(check.stdout).toContain("✓ deadcode: 2 file(s) reachable, 0 unused export(s)");
  });

  test("every subcommand prints its own usage for -h and --help, exits 0, and writes nothing", () => {
    const dir = makeTempDir();
    for (const command of [
      ["check"],
      ["dag"],
      ["explain"],
      ["init"],
      ["laws"],
      ["lint"],
      ["next"],
      ["oracle"],
      ["oracle", "lock"],
      ["papercut", "triage"],
      ["schemas"],
      ["typecheck"],
    ]) {
      for (const flag of ["-h", "--help"]) {
        const run = Bun.spawnSync(
          [process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), ...command, flag],
          { cwd: dir, stdout: "pipe", stderr: "pipe" },
        );
        expect({ command, flag, exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({
          command,
          flag,
          exitCode: 0,
          stderr: "",
        });
        expect(run.stdout.toString()).toStartWith(`Usage: starship ${Array.join(command, " ")}`);
      }
    }
    expect(readdirSync(dir)).toEqual([]);
    expect(runCli(["papercut", "--help"], dir).stdout).toStartWith(
      "Usage: starship papercut triage",
    );
    expect(runCli(["init", "--force", "-h"], dir).stdout).toStartWith("Usage: starship init");
    expect(readdirSync(dir)).toEqual([]);

    const bad = runCli(["init", "--bogus"], dir);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toStartWith("Unknown argument: --bogus\n\nUsage: starship init");
  });

  test("init followed by check passes in a fresh monorepo", () => {
    const dir = makeInstalledRepo();
    writeWorkspace(dir, "package.json", {
      name: "acme",
      private: true,
      workspaces: ["apps/*", "packages/*"],
    });
    writeWorkspace(dir, "apps/web/package.json", {
      name: "@acme/web",
      dependencies: { "@acme/ui": "workspace:*" },
    });
    writeWorkspace(dir, "packages/ui/package.json", {
      name: "@acme/ui",
      dependencies: { "@acme/model": "workspace:*" },
    });
    writeWorkspace(dir, "packages/model/package.json", { name: "@acme/model" });

    const init = runCli(["init"], dir);
    expect(init.exitCode).toBe(0);
    expect(init.stdout).toContain('declares 3 workspace(s) as kind "tooling"');

    fillStarterDocs(dir);
    const check = runCli(["check"], dir);
    expect(check.stderr).toBe("");
    expect(check.exitCode).toBe(0);
    expect(check.stdout).toContain("✓ setup: valid");
    expect(check.stdout).toContain("✓ dag: 3 workspace(s), 2 production edge(s), acyclic");
    expect(check.stdout).toContain("✓ context: 3 file(s) valid");
    expect(check.stdout).not.toContain("✗");
  });
});
