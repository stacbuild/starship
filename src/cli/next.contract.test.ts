import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Array, Record, Result, Schema, String } from "effect";
import type { NextReport, StarshipConfigInput } from "../core/index.ts";
import { CORE_RULE_META, NextOutput } from "../core/index.ts";
import { writeOracleLock } from "../oracle/lock.ts";
import { lockWorkspaces } from "./check-reports.ts";
import type { FormatRun, NextCommandDeps, NextRun, TypecheckRun } from "./index.ts";
import {
  runCheckCommand,
  runInit,
  runNextCommand,
  starshipVersion,
  TYPECHECK_RULE_META,
} from "./index.ts";
import { COHERENCE_AUDIT } from "./objective-text.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const TODAY = "2026-06-01";

const APP = "@acme/app";

const CLEAN_LINT: NextRun = {
  exitCode: 0,
  report: Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ diagnostics: [] }),
  ),
};

const CLEAN_ORACLE: NextRun = {
  exitCode: 0,
  report: Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      exitCode: 0,
      packages: [],
    }),
  ),
};

const CLEAN_TYPES: TypecheckRun = { status: "checked", checker: "bun check", projects: [] };

const CLEAN_FORMAT: FormatRun = { exitCode: 0, files: [], problem: "" };

const unformattedIndex = async (): Promise<FormatRun> => ({
  exitCode: 1,
  files: ["src/index.ts"],
  problem: "",
});

const BASE_PACKS: StarshipConfigInput["packs"] = [
  { pack: "core" },
  { pack: "sunsets" },
  { pack: "papercuts" },
  { pack: "context" },
];

const decodeOutput = (input: unknown) =>
  Schema.decodeUnknownResult(Schema.fromJsonString(NextOutput))(input).pipe(Result.getOrThrow);

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-next-"));
  dirs.push(dir);
  return dir;
}

function write(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, text] of Record.toEntries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

function writeConfig(dir: string, packs: StarshipConfigInput["packs"]): void {
  const config: StarshipConfigInput = {
    workspaces: { packages: { [APP]: { kind: "tooling" } } },
    packs,
  };
  writeFileSync(
    join(dir, "starship.config.ts"),
    `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(config))};\n`,
  );
}

function writeConfigCode(dir: string, packs: ReadonlyArray<string>): void {
  writeFileSync(
    join(dir, "starship.config.ts"),
    Array.join(
      [
        'import { Starship } from "@stacbuild/starship";',
        "",
        "export default Starship.define({",
        `  workspaces: { packages: { ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(APP))}: { kind: "tooling" } } },`,
        "  packs: [",
        ...Array.map(packs, (pack) => `    ${pack}`),
        "  ],",
        "});",
        "",
      ],
      "\n",
    ),
  );
}

function oracleFile(id: string): string {
  return Array.join(
    [
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      `oracleProperty({ id: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(id))}, law: { statement: "The answer stays 42." } });`,
      "",
    ],
    "\n",
  );
}

function makeRepo(packs: StarshipConfigInput["packs"] = BASE_PACKS): string {
  const dir = tempDir();
  mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(dir, "node_modules/@stacbuild/starship"), "dir");
  runInit(dir);
  write(dir, {
    "AGENTS.md": "# Acme\n\nMinimal app.\n",
    "CONTEXT-MAP.md":
      "# Acme context map\n\n| Workspace | Kind | Owns |\n| :--- | :--- | :--- |\n| `.` | `tooling` | Root |\n",
    "GLOSSARY.md": "# Acme Glossary\n\n- **Order:** A purchase.\n",
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: APP,
        exports: "./src/index.ts",
      }),
    ),
    "tsconfig.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        extends: "@stacbuild/starship/tsconfig.json",
        compilerOptions: { types: [] },
        include: ["src"],
      }),
    ),
    "src/index.ts": "export const answer = 42;\n",
  });
  writeConfig(dir, packs);
  return dir;
}

type NextResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: ReadonlyArray<string>;
};

async function runNext(
  dir: string,
  args: ReadonlyArray<string> = ["--json"],
  deps: NextCommandDeps = {},
): Promise<NextResult> {
  const out: Array<string> = [];
  const err: Array<string> = [];
  const calls: Array<string> = [];
  const exitCode = await runNextCommand(args, dir, {
    io: {
      stdout: (text) => {
        out.push(text);
      },
      stderr: (text) => {
        err.push(text);
      },
    },
    today: TODAY,
    bunVersion: "1.5.0",
    checkTypes: async () => {
      calls.push("typecheck");
      return CLEAN_TYPES;
    },
    checkFormat: async () => {
      calls.push("format");
      return CLEAN_FORMAT;
    },
    runLintReport: async () => {
      calls.push("lint");
      return CLEAN_LINT;
    },
    runOracleReport: async () => {
      calls.push("oracle");
      return CLEAN_ORACLE;
    },
    ...deps,
  });
  return { exitCode, stdout: Array.join(out, ""), stderr: Array.join(err, ""), calls };
}

function reportOf(stdout: string): NextReport {
  const output = decodeOutput(stdout);
  if (output.status === "error") {
    throw new Error(`starship next failed: ${output.error}`);
  }
  return output;
}

async function nextOn(dir: string, today: string): Promise<NextReport> {
  return reportOf((await runNext(dir, ["--json"], { today })).stdout);
}

type Diagnostic = {
  readonly code: string;
  readonly filename: string;
  readonly line: number;
  readonly message: string;
  readonly severity?: string;
};

function lintRun(exitCode: number, diagnostics: ReadonlyArray<Diagnostic>): NextRun {
  return {
    exitCode,
    report: Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        diagnostics: Array.map(diagnostics, ({ code, filename, line, message, severity }) => ({
          message,
          code,
          severity: severity ?? "error",
          filename,
          labels: [{ span: { offset: 0, length: 1, line, column: 1 } }],
        })),
      }),
    ),
  };
}

const lintOnce = (run: NextRun) => async () => run;

const LADDER_PACKS: ReadonlyArray<string> = [
  "Starship.core(),",
  "Starship.sunsets(),",
  "Starship.papercuts(),",
  "Starship.context(),",
];

const FILE_SIZE_SNIPPET = 'Starship.fileSize({ budgets: [{ max: 100, paths: ["**/src/**"] }] }),';

const BIG_ELEMENTS = globalThis.Array.from({ length: 98 }, (_, index) =>
  index === 3 ? `  ${index}, // trailing` : `  ${index},`,
);

const LADDER_SOURCES = {
  "src/index.ts": Array.join(
    [
      'import { total } from "./big.ts";',
      'import { route } from "./shell/route.ts";',
      "",
      "export const answer = route(total, [total]);",
      "",
    ],
    "\n",
  ),
  "src/big.ts": Array.join(
    [
      "// leading note",
      "",
      "/*",
      " * block note",
      " */",
      "export const total = [",
      ...BIG_ELEMENTS.slice(0, 50),
      "",
      "  // inner note",
      ...BIG_ELEMENTS.slice(50),
      "].length;",
      "",
    ],
    "\n",
  ),
  "src/shell/route.ts": Array.join(
    [
      "export function route(value: number, values: ReadonlyArray<number>): number {",
      "  let sum = value > 0 ? value : 0;",
      "  if (sum > 10 && sum < 100) {",
      "    sum = sum || 1;",
      "  }",
      "  for (const item of values) {",
      "    sum += item;",
      "  }",
      "  while (sum > 1000) {",
      "    sum -= 1000;",
      "  }",
      "  switch (sum) {",
      "    case 1:",
      "      return 1;",
      "    case 2:",
      "      return 2;",
      "    default:",
      "      return [value].map((n) => (n > 0 && n < 5 ? n : sum)).length;",
      "  }",
      "}",
      "",
    ],
    "\n",
  ),
};

function ladderRepo(packs: ReadonlyArray<string>): string {
  const dir = makeRepo();
  write(dir, LADDER_SOURCES);
  writeConfigCode(dir, packs);
  return dir;
}

const skippedFor = async (
  decl: StarshipConfigInput["workspaces"]["packages"][string],
): Promise<ReadonlyArray<string>> => {
  const dir = makeRepo();
  write(dir, {
    "starship.config.ts": `export default ${Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        workspaces: { packages: { [APP]: decl } },
        packs: BASE_PACKS,
      }),
    )};\n`,
  });
  return Array.map(reportOf((await runNext(dir)).stdout).rungs.skipped, ({ rung }) => rung);
};

describe("starship next", () => {
  test("a repository without starship.config.ts gets the install and init commands as a Setup objective", async () => {
    const dir = tempDir();
    write(dir, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: APP,
          private: true,
        }),
      ),
    });
    const fresh = await runNext(dir);
    expect(fresh.exitCode).toBe(1);
    const report = reportOf(fresh.stdout);
    expect(report.status).toBe("work");
    expect(report.objective).toMatchObject({
      _tag: "Setup",
      rule: "starship/config",
      blocks: "all",
      commands: [
        `bun add --dev --exact @stacbuild/starship@${starshipVersion()}`,
        "bunx starship init",
      ],
      verify: "starship check --only setup",
    });
    expect(report.evaluated).toEqual(["setup"]);
    expect(report.skippedSteps).toContainEqual({ step: "lint", reason: "setup failed" });
    expect(report.rungs).toEqual({ on: [], missing: [], skipped: [] });

    write(dir, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: APP,
          private: true,
          devDependencies: { "@stacbuild/starship": starshipVersion() },
        }),
      ),
    });
    const installed = await runNext(dir, []);
    expect(installed.exitCode).toBe(1);
    expect(installed.stdout).toStartWith("✗ next: fix setup (starship/config)\n");
    expect(installed.stdout).toContain("  run:     bunx starship init\n");
    expect(installed.stdout).not.toContain("bun add");
    expect(installed.stdout).toContain("  then:    starship next\n");
  });

  test("a legacy .oxlintrc.json blocks next only while Starship lint is on and no active sunset waives it", async () => {
    const ledgers = ["Starship.sunsets(),", "Starship.papercuts(),", "Starship.context(),"];
    const linted = ["Starship.boundaries(),", "Starship.lintBugs(),", ...ledgers];
    const legacyRepo = (packs: ReadonlyArray<string>): string => {
      const dir = makeRepo();
      write(dir, { ".oxlintrc.json": "{}\n" });
      writeConfigCode(dir, packs);
      return dir;
    };
    const tsconfigRung = { _tag: "Rung", rung: "tsconfig" };

    const unlinted = await nextOn(legacyRepo(["Starship.boundaries(),", ...ledgers]), TODAY);
    expect(unlinted.objective).toMatchObject(tsconfigRung);
    expect(unlinted.evaluated).toContain("lint");

    const dir = legacyRepo(linted);
    expect(await nextOn(dir, TODAY)).toMatchObject({
      objective: { _tag: "Setup", rule: "starship/stale-oxlint-config", file: ".oxlintrc.json" },
      evaluated: ["setup"],
    });

    write(dir, {
      "sunsets.yaml": Array.join(
        [
          "- id: legacy-oxlint",
          "  paths: [.oxlintrc.json]",
          "  reason: Lint moves to Starship in its own PR.",
          "  trigger: { kind: state, check: Lint moved }",
          '  expires: "2026-07-01"',
          "  remove: Delete .oxlintrc.json.",
          "  owner: alice",
          "  waiveLint:",
          "    - { rule: starship/stale-oxlint-config, path: .oxlintrc.json }",
          "",
        ],
        "\n",
      ),
    });
    expect((await nextOn(dir, TODAY)).objective).toMatchObject(tsconfigRung);
    expect((await nextOn(dir, "2026-07-02")).objective).toMatchObject({
      _tag: "Setup",
      rule: "starship/stale-oxlint-config",
      detail:
        "stale Oxlint config .oxlintrc.json conflicts with starship.config.ts; sunset legacy-oxlint no longer waives it: expired on 2026-07-01 (today: 2026-07-02)",
    });
  });

  test("an active waiver of starship/tsconfig-effect-plugin lets next move on until it expires", async () => {
    const dir = makeRepo();
    writeConfigCode(dir, [
      "Starship.boundaries(),",
      "Starship.tsconfig(),",
      "Starship.effect(),",
      "Starship.sunsets(),",
      "Starship.papercuts(),",
      "Starship.context(),",
    ]);
    const cluster = { _tag: "Cluster", rule: "starship/tsconfig-effect-plugin" };
    expect((await nextOn(dir, TODAY)).objective).toMatchObject(cluster);
    write(dir, {
      "sunsets.yaml": Array.join(
        [
          "- id: legacy-effect-plugin",
          "  paths: [tsconfig.json]",
          "  reason: The Effect plugin comes in its own PR.",
          "  trigger: { kind: state, check: Plugin added }",
          '  expires: "2026-07-01"',
          "  remove: Extend the Effect preset.",
          "  owner: alice",
          "  waiveLint:",
          "    - { rule: starship/tsconfig-effect-plugin, path: tsconfig.json }",
          "",
        ],
        "\n",
      ),
    });
    expect((await nextOn(dir, TODAY)).objective).toMatchObject({ _tag: "Rung" });
    expect((await nextOn(dir, "2026-07-02")).objective).toMatchObject({ _tag: "Cluster" });
  });

  test("a stray Markdown file is a cluster of its own rule, with the fix in the sample", async () => {
    const dir = makeRepo();
    write(dir, { "src/README.md": "# Source\n" });
    const { objective } = await nextOn(dir, TODAY);
    expect(objective).toMatchObject({
      _tag: "Cluster",
      step: "context",
      rule: "starship/allowed-markdown",
      files: [{ file: "src/README.md" }],
    });
    const messages =
      objective?._tag === "Cluster" ? Array.map(objective.samples, ({ message }) => message) : [];
    expect(Array.join(messages, "")).toContain("Fix: Delete this file.");
  });

  test("an architecture lint cluster outranks a static one and keeps 5 files and 10 samples", async () => {
    const dir = makeRepo([...BASE_PACKS, { pack: "oracle" }]);
    const guard = "Oracles guard this module: move the code cleanly and re-run `starship check`.";
    const kindMatrix = Array.flatMap([4, 3, 1, 1, 1, 1, 1], (count, index) =>
      globalThis.Array.from({ length: count }, (_, line) => ({
        code: "starship(boundary-imports)",
        filename: `src/k${index}.ts`,
        line: line + 1,
        message: `src/k${index}.ts imports @acme/web [care] Move the code down. (run \`starship explain starship/kind-matrix\`) ${guard}`,
      })),
    );
    const lint = lintRun(1, [
      {
        code: "starship(file-size)",
        filename: "src/big.ts",
        line: 501,
        message:
          "src/big.ts has 612 lines of code, over its 500-line budget. [care] Split it. (run `starship explain starship/file-size`)",
      },
      ...kindMatrix,
      {
        code: "eslint(no-console)",
        filename: "src/index.ts",
        line: 1,
        message: "Unexpected console statement.",
        severity: "warning",
      },
    ]);
    const result = await runNext(dir, ["--json"], { runLintReport: lintOnce(lint) });
    expect(result.exitCode).toBe(1);
    const report = reportOf(result.stdout);
    expect(report.remaining).toEqual({ clusters: 2, findings: 13 });
    expect(report.evaluated).toContain("lint");
    expect(report.skippedSteps).toContainEqual({
      step: "oracle",
      reason: "a cluster before the specs layer comes first",
    });
    const [first] = CORE_RULE_META["starship/kind-matrix"].ways;
    expect(report.objective).toMatchObject({
      _tag: "Cluster",
      step: "lint",
      layer: "architecture",
      fixClass: "structural",
      rule: "starship/kind-matrix",
      scope: { workspace: APP, kind: "tooling" },
      findings: 12,
      files: [
        { file: "src/k0.ts", findings: 4 },
        { file: "src/k1.ts", findings: 3 },
        { file: "src/k2.ts", findings: 1 },
        { file: "src/k3.ts", findings: 1 },
        { file: "src/k4.ts", findings: 1 },
      ],
      omitted: { files: 2, samples: 2 },
      fix: first,
      guard,
      explain: "starship explain starship/kind-matrix",
      verify: "starship lint src/k0.ts src/k1.ts src/k2.ts src/k3.ts src/k4.ts",
    });
    expect(report.objective).toHaveProperty("samples.length", 10);
    expect(report.objective).toHaveProperty("samples.0", {
      file: "src/k0.ts",
      line: 1,
      message:
        "src/k0.ts imports @acme/web [care] Move the code down. (run `starship explain starship/kind-matrix`)",
    });

    const text = await runNext(dir, [], { runLintReport: lintOnce(lint) });
    expect(text.stdout).toStartWith("✗ next: 1 cluster to fix (architecture, structural)\n");
    expect(text.stdout).toContain(
      "  rule:    starship/kind-matrix  (run `starship explain starship/kind-matrix`)\n",
    );
    expect(text.stdout).toContain(`  scope:   ${APP} (tooling): 7 files, 12 findings\n`);
    expect(text.stdout).toContain("           (+2 more files)\n");
    expect(text.stdout).toContain(`  guard:   ${guard}\n`);
    expect(text.stdout).toContain(
      "  then:    starship next   (1 more cluster, 13 findings evaluated)\n",
    );
  });

  test("an architecture cluster from the dag step stops before lint and oracle run", async () => {
    const dir = makeRepo();
    write(dir, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "packages/model/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@acme/model",
          dependencies: { "@acme/web": "workspace:*" },
        }),
      ),
      "packages/web/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/web" }),
      ),
    });
    rmSync(join(dir, "src"), { recursive: true });
    const config: StarshipConfigInput = {
      workspaces: {
        packages: { "@acme/model": { kind: "shared" }, "@acme/web": { kind: "service" } },
      },
      packs: BASE_PACKS,
    };
    writeFileSync(
      join(dir, "starship.config.ts"),
      `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(config))};\n`,
    );
    const result = await runNext(dir);
    expect(result.exitCode).toBe(1);
    expect(result.calls).toEqual([]);
    const report = reportOf(result.stdout);
    expect(report.objective).toMatchObject({
      _tag: "Cluster",
      step: "dag",
      layer: "architecture",
      rule: "starship/kind-matrix",
      scope: { workspace: "@acme/model", kind: "shared" },
      verify: "starship check --only dag",
    });
    expect(report.skippedSteps).toContainEqual({
      step: "lint",
      reason: "an inputs or architecture cluster comes first",
    });
  });

  test("a differing oracles.lock stops at a human gate before lint runs, and clears once locked", async () => {
    const dir = makeRepo([
      ...BASE_PACKS,
      { pack: "oracle", lock: {}, strict: [{ kind: ["tooling"] }] },
    ]);
    write(dir, { "src/answer.oracle.test.ts": oracleFile("answer-stays") });
    const failing = lintRun(1, [
      { code: "eslint(no-debugger)", filename: "src/index.ts", line: 1, message: "`debugger`" },
    ]);
    const calls: Array<string> = [];
    const gated = await runNext(dir, ["--json"], {
      runLintReport: async () => {
        calls.push("lint");
        return failing;
      },
    });
    expect(gated.exitCode).toBe(1);
    expect(calls).toEqual([]);
    const report = reportOf(gated.stdout);
    expect(report.status).toBe("gate");
    expect(report.objective).toMatchObject({
      _tag: "HumanGate",
      gate: "oracle-lock",
      laws: { added: ["answer-stays"], changed: [], removed: [] },
      never: ["edit oracles.lock", "run starship oracle lock before a human approves"],
      resume: "starship next",
    });
    expect(report.evaluated).toEqual(["setup", "lock"]);

    const text = await runNext(dir, [], { runLintReport: lintOnce(failing) });
    expect(text.stdout).toStartWith("■ next: stop for human approval (oracle-lock)\n");
    expect(text.stdout).toContain("  laws:    + added answer-stays\n");
    expect(text.stdout).toContain(
      `  audit:   ${Array.join(COHERENCE_AUDIT, `\n${String.repeat(11)(" ")}`)}\n  ask:`,
    );
    expect(COHERENCE_AUDIT).toHaveLength(3);
    expect(COHERENCE_AUDIT[0]).toContain("`starship laws --package <pkg>`");
    expect(COHERENCE_AUDIT[2]).toContain("step 10 of the `oracles-design` skill");
    expect(gated.stdout).not.toContain("oracles-design");

    writeOracleLock(dir, lockWorkspaces(dir), {});
    const unlocked = reportOf(
      (await runNext(dir, ["--json"], { runLintReport: lintOnce(failing) })).stdout,
    );
    expect(unlocked.objective).toMatchObject({ _tag: "Cluster", rule: "no-debugger" });
  });

  test("a custom rule whose only way is a person's stops at a person-only gate", async () => {
    const dir = makeRepo([
      ...BASE_PACKS,
      {
        pack: "rules",
        rules: [
          {
            id: "acme/no-legacy",
            from: { kind: ["tooling"] },
            deny: { kind: ["service"] },
            why: "Legacy imports need the platform owner's approval.",
            ways: [{ safety: "person", text: "Ask the platform owner to approve the import." }],
          },
        ],
      },
    ]);
    const lint = lintRun(1, [
      {
        code: "starship(boundary-imports)",
        filename: "src/index.ts",
        line: 1,
        message:
          "src/index.ts imports @acme/legacy [person] Ask the platform owner to approve the import. (run `starship explain acme/no-legacy`)",
      },
    ]);
    const result = await runNext(dir, ["--json"], { runLintReport: lintOnce(lint) });
    expect(result.exitCode).toBe(1);
    const report = reportOf(result.stdout);
    expect(report.status).toBe("gate");
    expect(report.objective).toMatchObject({
      _tag: "HumanGate",
      gate: "person-only",
      rule: "acme/no-legacy",
      files: ["src/index.ts"],
      ask: "Ask the platform owner to approve the import.",
      resume: "starship next",
    });
  });

  test("a clean repository walks the rung ladder with budgets that its files already meet", async () => {
    const first = await runNext(ladderRepo(LADDER_PACKS));
    expect(first.exitCode).toBe(1);
    const fileSize = reportOf(first.stdout);
    expect(Array.map(fileSize.rungs.skipped, ({ rung }) => rung)).toEqual([
      "kinds",
      "ui",
      "database",
      "ambientEnv",
      "effect",
      "effect-transport",
      "thinShell",
      "e2e",
    ]);
    expect(fileSize.objective).toMatchObject({
      _tag: "Rung",
      rung: "fileSize",
      layer: "static",
      config: { file: "starship.config.ts", at: "packs", snippet: FILE_SIZE_SNIPPET },
    });

    const dir = ladderRepo([...LADDER_PACKS, FILE_SIZE_SNIPPET]);
    const oracle = reportOf((await runNext(dir, ["--json"])).stdout);
    expect(oracle.rungs.on).toContain("fileSize");
    expect(oracle.objective).toMatchObject({
      _tag: "Rung",
      rung: "oracle",
      config: { snippet: "Starship.oracle()," },
    });
    expect(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(oracle.objective).pipe(
        Result.getOrThrow,
      ),
    ).not.toContain("bun add");

    const text = await runNext(dir, []);
    expect(text.stdout).toStartWith("→ next rung: oracle (specs)\n");
    expect(text.stdout).toContain(
      "  config:  starship.config.ts, packs:\n             Starship.oracle(),\n",
    );
    expect(text.stdout).toContain("  read:    oracles-setup\n");
  });

  test("every applicable rung on and every step clean is Done with exit 0", async () => {
    const dir = makeRepo([
      ...BASE_PACKS,
      { pack: "fileSize", budgets: [{ max: 500, paths: ["**/src/**"] }] },
      {
        pack: "oracle",
        lock: {},
        maxStatementChars: 1100,
        banFakeAttribution: true,
        strict: [{ packages: [APP] }],
      },
    ]);
    write(dir, { "src/answer.oracle.test.ts": oracleFile("answer-stays") });
    writeOracleLock(dir, lockWorkspaces(dir), {});
    const result = await runNext(dir);
    expect(result.exitCode).toBe(0);
    expect(result.calls).toEqual(["typecheck", "format", "lint", "oracle"]);
    const report = reportOf(result.stdout);
    expect(report.status).toBe("done");
    expect(report.objective).toEqual({ _tag: "Done" });
    expect(report.remaining).toEqual({ clusters: 0, findings: 0 });
    expect(report.rungs.missing).toEqual([]);
    expect(Array.map(report.rungs.skipped, ({ rung }) => rung)).toEqual([
      "kinds",
      "ui",
      "database",
      "ambientEnv",
      "effect",
      "effect-transport",
      "thinShell",
      "e2e",
    ]);
    expect(report.skippedSteps).toEqual([
      { step: "e2e", reason: "not enabled by starship.config.ts" },
    ]);

    const text = await runNext(dir, []);
    expect(text.stdout).toStartWith(
      "✓ Full Starship: every applicable rung is on and starship check passes.\n",
    );
    expect(text.stdout).toContain("  skipped: kinds (the repository has one workspace)\n");
  });

  test("oracle failures and gaps cluster per package and verify with starship oracle <package>", async () => {
    const dir = makeRepo([...BASE_PACKS, { pack: "oracle" }]);
    const failing: NextRun = {
      exitCode: 1,
      report: Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          exitCode: 1,
          packages: [
            {
              package: dir,
              name: APP,
              status: "failed",
              exitCode: 1,
              strictOwnership: false,
              unownedFunctions: [],
              gaps: [
                {
                  id: "1",
                  key: "k",
                  outcome: "Survived",
                  source: join(dir, "src/index.ts"),
                  line: 1,
                  original: "42",
                  replacement: "0",
                },
              ],
              failures: [
                {
                  file: join(dir, "src/answer.oracle.test.ts"),
                  test: "answer-stays",
                  kind: "law",
                  detail: "counterexample 41",
                },
              ],
              problems: [],
            },
          ],
        }),
      ),
    };
    const result = await runNext(dir, ["--json"], { runOracleReport: async () => failing });
    expect(result.exitCode).toBe(1);
    const report = reportOf(result.stdout);
    expect(report.remaining).toEqual({ clusters: 2, findings: 2 });
    expect(report.objective).toMatchObject({
      _tag: "Cluster",
      step: "oracle",
      layer: "specs",
      fixClass: "blocking",
      rule: "oracle/failure",
      files: [{ file: "src/answer.oracle.test.ts", findings: 1 }],
      verify: `starship oracle ${APP}`,
    });
  });

  test("a failing lint run without error diagnostics is a blocking lint-run cluster", async () => {
    const dir = makeRepo();
    const result = await runNext(dir, ["--json"], {
      runLintReport: async () => ({ exitCode: 2, report: "" }),
    });
    expect(result.exitCode).toBe(1);
    expect(reportOf(result.stdout).objective).toMatchObject({
      _tag: "Cluster",
      step: "lint",
      layer: "static",
      fixClass: "blocking",
      rule: "starship/lint-run",
      findings: 1,
      verify: "starship lint",
    });
  });

  test("a type error outranks an unformatted file and a lint finding, and a checker that cannot start is its own cluster", async () => {
    const dir = makeRepo();
    const typeError: TypecheckRun = {
      status: "checked",
      checker: "bun check",
      projects: [
        {
          project: "tsconfig.json",
          exitCode: 1,
          output: "",
          diagnostics: [
            { file: "src/index.ts", line: 3, message: "src/index.ts(3,1): error TS2322: Wrong." },
          ],
        },
      ],
    };
    const deps: NextCommandDeps = {
      checkTypes: async () => typeError,
      checkFormat: unformattedIndex,
      runLintReport: lintOnce(
        lintRun(1, [
          { code: "eslint(no-debugger)", filename: "src/index.ts", line: 1, message: "`debugger`" },
        ]),
      ),
    };
    const report = reportOf((await runNext(dir, ["--json"], deps)).stdout);
    expect(report.remaining).toEqual({ clusters: 3, findings: 3 });
    expect(report.evaluated).toContain("typecheck");
    expect(report.evaluated).toContain("format");
    expect(report.objective).toMatchObject({
      _tag: "Cluster",
      step: "typecheck",
      layer: "static",
      fixClass: "blocking",
      rule: "starship/type-error",
      scope: { workspace: APP, kind: "tooling" },
      files: [{ file: "src/index.ts", findings: 1 }],
      fix: TYPECHECK_RULE_META["starship/type-error"].ways[0],
      verify: "starship check --only typecheck",
    });

    const unformatted = reportOf(
      (await runNext(dir, ["--json"], { checkFormat: unformattedIndex })).stdout,
    );
    expect(unformatted.objective).toMatchObject({
      step: "format",
      fixClass: "cosmetic",
      rule: "starship/unformatted",
      verify: "starship check --only format",
    });

    const refused = reportOf(
      (
        await runNext(dir, ["--json"], {
          checkTypes: async () => ({ status: "refused", problem: "@effect/tsgo is not installed" }),
        })
      ).stdout,
    );
    expect(refused.objective).toMatchObject({
      step: "typecheck",
      rule: "starship/typecheck-run",
      samples: [{ message: "@effect/tsgo is not installed" }],
    });
  });

  test("an unknown flag or an unreadable lint report exits 2 with a NextError under --json", async () => {
    const dir = makeRepo();
    const unknown = await runNext(dir, ["--json", "--bogus"]);
    expect(unknown.exitCode).toBe(2);
    expect(decodeOutput(unknown.stdout)).toEqual({
      version: 1,
      status: "error",
      error: "Unknown argument: --bogus",
    });

    const plain = await runNext(dir, ["--bogus"]);
    expect(plain.exitCode).toBe(2);
    expect(plain.stdout).toBe("");
    expect(plain.stderr).toContain("Unknown argument: --bogus\n\nUsage: starship next");

    const help = await runNext(dir, ["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toStartWith("Usage: starship next [--json]\n");

    const unreadable = await runNext(dir, ["--json"], {
      runLintReport: async () => ({ exitCode: 1, report: "not json" }),
    });
    expect(unreadable.exitCode).toBe(2);
    const error = decodeOutput(unreadable.stdout);
    expect(error.status).toBe("error");
    expect(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(error).pipe(
        Result.getOrThrow,
      ),
    ).toContain("the bun lint JSON report does not decode");
  });

  test("the Starship repository itself is Full Starship with its expected rungs skipped", async () => {
    const result = await runNext(PACKAGE_ROOT);
    const report = reportOf(result.stdout);
    expect(report.rungs.missing).toEqual([]);
    expect(Array.map(report.rungs.skipped, ({ rung }) => rung)).toEqual([
      "kinds",
      "ui",
      "database",
      "ambientEnv",
      "thinShell",
      "e2e",
    ]);
    expect(report.objective).toEqual({ _tag: "Done" });
    expect(result.exitCode).toBe(0);
  });

  test("starship check --only setup catches the bun-version problem that next verifies with it", async () => {
    const dir = makeRepo([...BASE_PACKS, { pack: "oracle" }]);
    let out = "";
    const code = await runCheckCommand(["--only", "setup"], dir, {
      io: {
        stdout: (text) => {
          out += text;
        },
        stderr: () => {},
      },
      today: TODAY,
      bunVersion: "1.4.4",
    });
    expect(code).toBe(2);
    expect(out).toContain("starship/bun-version");
  });

  test("a client-only ui workspace without server paths skips the ui rung and gets a zero-option thinShell rung", async () => {
    const dir = makeRepo();
    const packs = [
      ...BASE_PACKS,
      { pack: "ambientEnv", allow: [{ kind: ["service", "ui", "tooling"] }] },
      { pack: "fileSize", budgets: [{ max: 500, paths: ["**/src/**"] }] },
    ];
    write(dir, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: APP,
          version: "1.0.0",
          exports: "./src/index.ts",
          dependencies: { react: "19.0.0" },
        }),
      ),
      "starship.config.ts": `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))({ workspaces: { packages: { [APP]: { kind: "ui" } } }, packs }))};\n`,
    });
    const report = reportOf((await runNext(dir)).stdout);
    expect(Array.some(report.rungs.skipped, ({ rung }) => rung === "ui")).toBe(true);
    expect(report.objective).toMatchObject({
      _tag: "Rung",
      rung: "thinShell",
      config: { at: "packs", snippet: "Starship.thinShell()," },
    });
  });

  test("a repository with only a ui library skips the ui and e2e rungs, and an app ui needs e2e", async () => {
    const library = await skippedFor({ kind: "ui", ui: { library: true } });
    expect(library).toContain("ui");
    expect(library).toContain("e2e");
    expect(library).not.toContain("thinShell");
    expect(await skippedFor({ kind: "ui" })).not.toContain("e2e");
  });

  test("a specs/local lint diagnostic does not prevent oracle from running and surfacing a blocking oracle/failure", async () => {
    const dir = makeRepo([...BASE_PACKS, { pack: "oracle" }]);
    const lintWithOracleLint: NextRun = {
      exitCode: 1,
      report: Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          diagnostics: [
            {
              code: "oracle(law-concise)",
              severity: "error",
              filename: "src/answer.oracle.test.ts",
              message: "statement is too long (run `starship explain oracle/law-concise`)",
              labels: [{ span: { line: 4, column: 1 } }],
            },
          ],
        }),
      ),
    };
    const failingOracle: NextRun = {
      exitCode: 1,
      report: Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          exitCode: 1,
          packages: [
            {
              package: dir,
              name: APP,
              status: "failed",
              exitCode: 1,
              strictOwnership: false,
              unownedFunctions: [],
              gaps: [],
              failures: [
                {
                  file: join(dir, "src/answer.oracle.test.ts"),
                  test: "answer-stays",
                  kind: "law",
                  detail: "counterexample 41",
                },
              ],
              problems: [],
            },
          ],
        }),
      ),
    };
    const result = await runNext(dir, ["--json"], {
      runLintReport: async () => lintWithOracleLint,
      runOracleReport: async () => failingOracle,
    });
    expect(result.exitCode).toBe(1);
    const report = reportOf(result.stdout);
    expect(report.evaluated).toContain("lint");
    expect(report.evaluated).toContain("oracle");
    expect(report.objective).toMatchObject({
      _tag: "Cluster",
      step: "oracle",
      layer: "specs",
      fixClass: "blocking",
      rule: "oracle/failure",
    });
  });
});
