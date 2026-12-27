import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "effect";
import { INIT_TEMPLATE_PLACEHOLDERS } from "../context/index.ts";
import { checkSetup, parseCheckArgs, runCheck, runCheckCommand, runCli, runInit } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-setup-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(dir, "node_modules/@stacbuild/starship"), "dir");
  runInit(dir);
  writeFileSync(
    join(dir, "AGENTS.md"),
    "# Acme\n\nMinimal app. See `packages/<domain-name>/CONTEXT.md` and `Map<Term>`.\n",
  );
  writeFileSync(
    join(dir, "CONTEXT-MAP.md"),
    "# Acme context map\n\n| Workspace | Kind | Owns |\n| :--- | :--- | :--- |\n| `.` | `tooling` | Root |\n",
  );
  writeFileSync(join(dir, "GLOSSARY.md"), "# Acme Glossary\n\n- **Order:** A purchase.\n");
  return dir;
}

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
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

describe("setup self-check and unified check command", () => {
  test("every INIT_TEMPLATE_PLACEHOLDERS token appears in templates/ outside code spans", () => {
    const templatesDir = join(PACKAGE_ROOT, "templates");
    const combined = readdirSync(templatesDir)
      .filter((name) => name.endsWith(".md"))
      .map((name) => readFileSync(join(templatesDir, name), "utf8"))
      .join("\n");
    for (const token of INIT_TEMPLATE_PLACEHOLDERS) {
      expect(combined.includes(token), `placeholder missing from templates: ${token}`).toBe(true);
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

  test("skills link through stable node_modules path and survive .claude/skills symlinked to .agents/skills", () => {
    const dir = makeRepo();
    expect(readlinkSync(join(dir, ".agents/skills/writing"))).toBe(
      "../../node_modules/@stacbuild/starship/skills/writing",
    );

    const shared = mkdtempSync(join(tmpdir(), "starship-shared-skills-"));
    dirs.push(shared);
    mkdirSync(join(shared, "node_modules/@stacbuild"), { recursive: true });
    symlinkSync(PACKAGE_ROOT, join(shared, "node_modules/@stacbuild/starship"), "dir");
    mkdirSync(join(shared, ".agents/skills"), { recursive: true });
    mkdirSync(join(shared, ".claude"), { recursive: true });
    symlinkSync("../.agents/skills", join(shared, ".claude/skills"), "dir");

    expect(runInit(shared).exitCode).toBe(0);
    expect(runInit(shared, { force: true }).exitCode).toBe(0);
    expect(lstatSync(join(shared, ".agents/skills/writing")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(shared, ".agents/skills/writing"))).toBe(
      "../../node_modules/@stacbuild/starship/skills/writing",
    );
    expect(checkSetup(shared)).toMatchObject({ blocksAll: false, findings: [] });

    const danglingShared = mkdtempSync(join(tmpdir(), "starship-dangling-shared-"));
    dirs.push(danglingShared);
    mkdirSync(join(danglingShared, "node_modules/@stacbuild"), { recursive: true });
    symlinkSync(PACKAGE_ROOT, join(danglingShared, "node_modules/@stacbuild/starship"), "dir");
    mkdirSync(join(danglingShared, ".claude"), { recursive: true });
    symlinkSync("../.agents/skills", join(danglingShared, ".claude/skills"), "dir");
    expect(runInit(danglingShared, { force: true }).exitCode).toBe(0);
    expect(readlinkSync(join(danglingShared, ".agents/skills/writing"))).toBe(
      "../../node_modules/@stacbuild/starship/skills/writing",
    );
    expect(existsSync(join(danglingShared, ".agents/skills/writing/SKILL.md"))).toBe(true);
    expect(checkSetup(danglingShared)).toMatchObject({ blocksAll: false, findings: [] });

    const deepDir = mkdtempSync(join(tmpdir(), "starship-deep-skills-"));
    dirs.push(deepDir);
    mkdirSync(join(deepDir, "node_modules/@stacbuild"), { recursive: true });
    symlinkSync(PACKAGE_ROOT, join(deepDir, "node_modules/@stacbuild/starship"), "dir");
    mkdirSync(join(deepDir, "tools/ai/skills"), { recursive: true });
    mkdirSync(join(deepDir, ".agents"), { recursive: true });
    symlinkSync("../tools/ai/skills", join(deepDir, ".agents/skills"), "dir");
    expect(runInit(deepDir).exitCode).toBe(0);
    expect(readlinkSync(join(deepDir, ".agents/skills/writing"))).toBe(
      "../../../node_modules/@stacbuild/starship/skills/writing",
    );
    expect(existsSync(join(deepDir, ".agents/skills/writing/SKILL.md"))).toBe(true);
    expect(checkSetup(deepDir)).toMatchObject({ blocksAll: false, findings: [] });

    unlinkSync(join(deepDir, ".agents/skills/writing"));
    symlinkSync(
      "../../node_modules/@stacbuild/starship/skills/writing",
      join(deepDir, ".agents/skills/writing"),
      "dir",
    );
    expect(checkSetup(deepDir).findings.length).toBeGreaterThan(0);
    expect(runInit(deepDir, { force: true }).stdout).toContain(
      "✓ relinked .agents/skills/writing -> ../../../node_modules/@stacbuild/starship/skills/writing",
    );
    expect(checkSetup(deepDir)).toMatchObject({ blocksAll: false, findings: [] });
  });

  test("detects stale Oxlint configs, bunfig [lint], bad skill links, invalid oxlint rules, ledger placeholders, and scoped blocking", () => {
    const dir = makeRepo();
    expect(checkSetup(dir)).toMatchObject({ blocksAll: false, findings: [] });
    expect(runCheck(dir, { today: "2026-06-01" }).exitCode).toBe(0);

    writeFileSync(join(dir, "oxlint.config.ts"), "export default {};\n");
    writeFileSync(join(dir, "bunfig.toml"), "# [lint] comment only\n[fmt]\nsemi = true\n");
    const stale = checkSetup(dir);
    expect(stale.blocksAll).toBe(false);
    expect(stale.findings.map((finding) => finding.rule)).toEqual(["starship/stale-oxlint-config"]);

    rmSync(join(dir, "oxlint.config.ts"));
    writeFileSync(join(dir, "bunfig.toml"), '[lint.rules]\n"no-console" = "off"\n');
    expect(checkSetup(dir).findings.map((finding) => finding.rule)).toEqual([
      "starship/bunfig-lint",
    ]);
    rmSync(join(dir, "bunfig.toml"));

    unlinkSync(join(dir, ".agents/skills/writing"));
    symlinkSync(
      join(dir, "node_modules/@stacbuild/starship/skills/gone"),
      join(dir, ".agents/skills/gone"),
    );
    const skillIssues = checkSetup(dir);
    expect(
      skillIssues.findings.some((f) =>
        f.detail.includes("missing skill symlink .agents/skills/writing"),
      ),
    ).toBe(true);
    expect(
      skillIssues.findings.some((f) => f.detail.includes("broken Starship skill symlink")),
    ).toBe(true);
    rmSync(join(dir, ".agents/skills/gone"));
    runInit(dir);

    writeFileSync(
      join(dir, "sunsets.yaml"),
      "# yaml-language-server: $schema=__STARSHIP_SUNSETS_SCHEMA__\n[]\n",
    );
    expect(checkSetup(dir).findings.map((finding) => finding.rule)).toEqual([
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

  test("flags the retired starship/no-em-dash rule in Starship.oxlint rules and overrides and in sunset waiveLint, and blocks lint only", () => {
    const dir = makeRepo();
    writeFileSync(
      join(dir, "starship.config.ts"),
      [
        'import { Starship } from "@stacbuild/starship";',
        "export default Starship.define({ workspaces: { packages: {} }, packs: [",
        "  Starship.core(),",
        "  Starship.sunsets(),",
        '  Starship.oxlint({ rules: { "starship/no-em-dash": "off", "no-console": "off" }, overrides: [{ files: ["docs/**"], rules: { "starship/no-em-dash": "off" } }] }),',
        "] });",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "legacy.md"), "# Legacy\n");
    writeFileSync(
      join(dir, "sunsets.yaml"),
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
      ].join("\n"),
    );

    const report = checkSetup(dir);
    expect(report).toMatchObject({ blocksAll: false, blocksLint: true });
    expect(
      report.findings.map(({ rule, file, detail }) => ({
        rule,
        file,
        detail: detail.split(";")[0],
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
    expect(Result.getOrUndefined(parseCheckArgs(["--fast"]))).toEqual({
      help: false,
      fast: true,
      only: undefined,
      skipCommands: false,
      keepGoing: false,
      warnDue: false,
    });
    expect(Result.getOrUndefined(parseCheckArgs(["--only", "dag,lint", "--warn-due"]))).toEqual({
      help: false,
      fast: false,
      only: ["dag", "lint"],
      skipCommands: false,
      keepGoing: false,
      warnDue: true,
    });
    expect(Result.getOrUndefined(parseCheckArgs(["--only=setup,context"]))?.only).toEqual([
      "setup",
      "context",
    ]);
    expect(Result.getOrUndefined(parseCheckArgs(["--keep-going"]))?.keepGoing).toBe(true);
    expect(Result.isFailure(parseCheckArgs(["--fast", "--only=dag"]))).toBe(true);
    expect(Result.isFailure(parseCheckArgs(["--only=bogus"]))).toBe(true);
    expect(Result.isFailure(parseCheckArgs(["--only=dag,"]))).toBe(true);
    expect(Result.isFailure(parseCheckArgs(["--only"]))).toBe(true);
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
      'import { Starship } from "@stacbuild/starship";\nexport default Starship.define({ workspaces: { packages: {} }, packs: [Starship.core(), Starship.oracle(), Starship.sunsets(), Starship.papercuts(), Starship.context()] });\n',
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
      runOracleStep: async () => {
        calls.push("oracle");
        return 0;
      },
    });
    expect(ok).toBe(0);
    expect(calls).toEqual(["typecheck", "format", "lint", "oracle"]);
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
      runOracleStep: async () => {
        calls.push("oracle");
        return 0;
      },
    });
    expect(fast).toBe(0);
    expect(calls).toEqual(["typecheck", "format", "lint"]);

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
      runOracleStep: async () => {
        calls.push("oracle");
        return 1;
      },
    });
    expect(maxExit).toBe(2);
    expect(calls).toEqual(["typecheck", "format", "lint", "oracle"]);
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
        runOracleStep: step("oracle", 0),
      });
      return { exitCode, calls, stdout: captured.stdout() };
    };

    const unlocked = await run([], 1);
    expect(unlocked.exitCode).toBe(1);
    expect(unlocked.calls).toEqual(["typecheck", "format", "lint"]);
    expect(unlocked.stdout).toContain(
      "- skipped oracle (lock, lint failed; pass --keep-going to run it anyway)\n",
    );
    expect(unlocked.stdout).toContain("✗ check: failed (exit 1)");
    expect(unlocked.stdout).not.toContain("$ starship oracle");

    const kept = await run(["--keep-going"], 1);
    expect(kept.exitCode).toBe(1);
    expect(kept.calls).toEqual(["typecheck", "format", "lint", "oracle"]);
    expect(kept.stdout).not.toContain("skipped oracle");

    const fast = await run(["--fast"], 0);
    expect(fast.exitCode).toBe(1);
    expect(fast.stdout).not.toContain("skipped oracle");

    const only = await run(["--only=lock,oracle"], 0);
    expect(only.exitCode).toBe(1);
    expect(only.calls).toEqual([]);
    expect(only.stdout).toContain("- skipped oracle (lock failed;");
    expect((await run(["--only=oracle"], 0)).calls).toEqual(["oracle"]);
  });
});
