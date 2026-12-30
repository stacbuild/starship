import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Array, Record, Result, Schema } from "effect";
import { loadStarshipConfig } from "../dag/index.ts";
import { commit, git, write } from "./check-repo.testkit.ts";
import type { CheckStep } from "./check.ts";
import { runCheck, runInit, runLint } from "./index.ts";
import { generateLintConfig } from "./lint-config.ts";
import { PACKAGE_ROOT } from "./package-root.ts";
import { checkSetup } from "./setup.ts";
import { runTypecheck } from "./typecheck.ts";

const TODAY = "2026-06-01";
const EXPIRED = "2026-07-02";
const EFFECT_RULE = "starship/tsconfig-effect-plugin";
const CONTEXT_RULE = "starship/context";
const ORACLE_TEST_RULE = "oracle/require-oracle-tests";
const LEGACY = "contexts/legacy-foo";
const FRESH = "packages/domains/new-domain";

const PACKAGES = {
  "@stacbuild/starship": PACKAGE_ROOT,
  "@effect/tsgo": dirname(fileURLToPath(import.meta.resolve("@effect/tsgo/package.json"))),
  effect: dirname(fileURLToPath(import.meta.resolve("effect/package.json"))),
};

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const lines = (...text: ReadonlyArray<string>): string => Array.join([...text, ""], "\n");

type Waiver = { readonly rule: string; readonly path: string };

const ledger = (
  waivers: ReadonlyArray<Waiver>,
  { paths = ["contexts"], trigger = "{ kind: state, check: Contexts moved }" } = {},
): string =>
  lines(
    "- id: legacy-contexts",
    `  paths: ${json(paths)}`,
    "  reason: The contexts move to the Starship layout one by one.",
    `  trigger: ${trigger}`,
    '  expires: "2026-07-01"',
    "  remove: Move the context.",
    "  owner: alice",
    "  waiveLint:",
    ...Array.map(waivers, ({ rule, path }) => `    - { rule: ${rule}, path: ${json(path)} }`),
  );

const configFile = (packs: string): string =>
  lines(
    'import { Starship } from "@stacbuild/starship";',
    "export default Starship.define({",
    '  workspaces: { packages: {}, globs: { "contexts/*": { kind: "domain" }, "packages/domains/*": { kind: "domain" } } },',
    `  packs: [${packs}],`,
    "});",
  );

const EFFECT_PACKS =
  "Starship.boundaries(), Starship.tsconfig(), Starship.effect(), Starship.sunsets()";
const CONTEXT_PACKS =
  "Starship.boundaries(), Starship.tsconfig(), Starship.context(), Starship.sunsets()";

const tsconfig = (compilerOptions: Readonly<Record<string, unknown>> = {}): string =>
  json({
    extends: "@stacbuild/starship/tsconfig.json",
    compilerOptions: { types: [], ...compilerOptions },
    include: ["src"],
  });

function fixture(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-waiver-rules-"));
  dirs.push(dir);
  const all = {
    "package.json": json({
      name: "acme",
      private: true,
      workspaces: ["contexts/*", "packages/domains/*"],
    }),
    "sunsets.yaml": "[]\n",
    [`${LEGACY}/package.json`]: json({ name: "@acme/legacy-foo" }),
    [`${LEGACY}/tsconfig.json`]: tsconfig(),
    [`${LEGACY}/src/index.ts`]: "export const total = 1;\n",
    ...files,
  };
  for (const [name, text] of Record.toEntries(all)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  for (const [name, target] of Record.toEntries(PACKAGES)) {
    const link = join(dir, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, "dir");
  }
  return dir;
}

const stepOf = (
  dir: string,
  step: CheckStep,
  { today = TODAY, runCommands = true }: { today?: string; runCommands?: boolean } = {},
) => runCheck(dir, { today, runCommands, steps: [step], explicitOnly: [step], checkSkills: false });

describe("a sunset waiveLint entry for starship/tsconfig-effect-plugin", () => {
  const warning = `! tsconfig [${LEGACY}/tsconfig.json] (${EFFECT_RULE})`;

  test("downgrades the finding to a warning by glob, directory, or file, until the entry expires or its trigger fires", () => {
    const bare = stepOf(fixture({ "starship.config.ts": configFile(EFFECT_PACKS) }), "tsconfig");
    expect(bare.exitCode).toBe(1);
    expect(bare.stdout).toContain(EFFECT_RULE);
    expect(bare.stdout).not.toContain("! tsconfig");

    for (const path of ["contexts/**", LEGACY, `./${LEGACY}/`, `${LEGACY}/tsconfig.json`]) {
      const dir = fixture({
        "starship.config.ts": configFile(EFFECT_PACKS),
        "sunsets.yaml": ledger([{ rule: EFFECT_RULE, path }]),
      });
      const waived = stepOf(dir, "tsconfig");
      expect({ path, exitCode: waived.exitCode }).toEqual({ path, exitCode: 0 });
      expect(waived.stdout).toContain("✓ tsconfig: 1 file(s) meet the floor");
      expect(waived.stdout).toContain(warning);
      expect(waived.stdout).toContain("    sunset:  legacy-contexts (sunsets.yaml)");
      const expired = stepOf(dir, "tsconfig", { today: EXPIRED });
      expect(expired.exitCode).toBe(1);
      expect(expired.stdout).not.toContain("! tsconfig");
    }

    const triggered = fixture({
      "starship.config.ts": configFile(EFFECT_PACKS),
      "sunsets.yaml": ledger([{ rule: EFFECT_RULE, path: LEGACY }], {
        trigger: '{ kind: command, run: "true" }',
      }),
    });
    expect(stepOf(triggered, "tsconfig").exitCode).toBe(1);
    expect(stepOf(triggered, "tsconfig", { runCommands: false }).exitCode).toBe(0);
  });

  test("reads literal brackets in the path, and leaves the tsconfigs of other workspaces failing", () => {
    const other = "contexts/other";
    const dir = fixture({
      "starship.config.ts": configFile(EFFECT_PACKS),
      "contexts/[tenant]/package.json": json({ name: "@acme/tenant" }),
      "contexts/[tenant]/tsconfig.json": tsconfig(),
      [`${other}/package.json`]: json({ name: "@acme/other" }),
      [`${other}/tsconfig.json`]: tsconfig(),
      "sunsets.yaml": ledger([
        { rule: EFFECT_RULE, path: "contexts/[tenant]" },
        { rule: EFFECT_RULE, path: LEGACY },
      ]),
    });
    const { exitCode, stdout } = stepOf(dir, "tsconfig");
    expect(exitCode).toBe(1);
    expect(stdout).toContain(`! tsconfig [contexts/[tenant]/tsconfig.json] (${EFFECT_RULE})`);
    expect(stdout).toContain(warning);
    expect(stdout).not.toContain(`! tsconfig [${other}/tsconfig.json]`);
    expect(stdout).toContain(`${other}/tsconfig.json: plugins is unset`);
  });

  test("keeps the tsconfig floor and starship typecheck failing on the workspace it waives", async () => {
    const dir = fixture({
      "starship.config.ts": configFile(EFFECT_PACKS),
      "sunsets.yaml": ledger([{ rule: EFFECT_RULE, path: "contexts/**" }]),
      [`${LEGACY}/tsconfig.json`]: tsconfig({
        strict: false,
        exactOptionalPropertyTypes: false,
        noUncheckedIndexedAccess: false,
      }),
      [`${LEGACY}/src/index.ts`]: 'export const total: number = "one";\n',
    });
    const { exitCode, stdout } = stepOf(dir, "tsconfig");
    expect(exitCode).toBe(1);
    expect(stdout).toContain(warning);
    for (const flag of ["strict", "exactOptionalPropertyTypes", "noUncheckedIndexedAccess"]) {
      expect(stdout).toContain(`${LEGACY}/tsconfig.json: ${flag} resolves to false`);
    }

    const output: Array<string> = [];
    const push = (text: string): void => {
      output.push(text);
    };
    expect(await runTypecheck([], dir, { stdout: push, stderr: push })).toBe(1);
    expect(Array.join(output, "")).toContain(`${LEGACY}/src/index.ts(1,14): error TS2322`);
  });
});

describe("a sunset waiveLint entry for starship/context", () => {
  const ROOT_DOCS = {
    "AGENTS.md": "# Repo\n",
    "CONTEXT-MAP.md": "# Map\n",
    "GLOSSARY.md": "# Glossary\n",
  };
  const glossary = `[${LEGACY}/GLOSSARY.md] (${CONTEXT_RULE}): missing required context-plane file`;
  const row = `[CONTEXT-MAP.md] (${CONTEXT_RULE}): domain workspace \`${LEGACY}\` is missing from CONTEXT-MAP.md`;

  test("downgrades the missing GLOSSARY.md and map row of a matched workspace by glob, directory, or file, until it expires", () => {
    for (const path of [
      "contexts/**",
      "contexts/*",
      LEGACY,
      `${LEGACY}/GLOSSARY.md`,
      "contexts/*/GLOSSARY.md",
    ]) {
      const dir = fixture({
        ...ROOT_DOCS,
        "starship.config.ts": configFile(CONTEXT_PACKS),
        "sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path }]),
      });
      expect(stepOf(dir, "ledgers").stdout).toContain("✓ sunsets.yaml: 1 active, none due");
      const waived = stepOf(dir, "context");
      expect({ path, exitCode: waived.exitCode }).toEqual({ path, exitCode: 0 });
      expect(waived.stdout).toContain(`! context ${glossary}`);
      expect(waived.stdout).toContain(`! context ${row}`);
      expect(waived.stdout).toContain("    sunset:  legacy-contexts (sunsets.yaml)");
      const expired = stepOf(dir, "context", { today: EXPIRED });
      expect(expired.exitCode).toBe(1);
      expect(expired.stdout).toContain(`✗ context ${glossary}`);
      expect(expired.stdout).toContain(`✗ context ${row}`);
    }
  });

  test("keeps failing a workspace outside its path, and a waiver path in the workspace that names neither it nor its GLOSSARY.md", () => {
    const fresh = {
      ...ROOT_DOCS,
      "starship.config.ts": configFile(CONTEXT_PACKS),
      [`${FRESH}/package.json`]: json({ name: "@acme/new-domain" }),
      [`${FRESH}/tsconfig.json`]: tsconfig(),
    };
    const { exitCode, stdout } = stepOf(
      fixture({ ...fresh, "sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path: LEGACY }]) }),
      "context",
    );
    expect(exitCode).toBe(1);
    expect(stdout).toContain(`! context ${glossary}`);
    expect(stdout).toContain(`✗ context [${FRESH}/GLOSSARY.md] (${CONTEXT_RULE})`);
    expect(stdout).toContain(`domain workspace \`${FRESH}\` is missing from CONTEXT-MAP.md`);

    const source = fixture({
      ...fresh,
      "sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path: `${LEGACY}/src` }]),
    });
    expect(stepOf(source, "context").stdout).toContain(`✗ context ${glossary}`);
  });

  test("never waives the root files, a broken link, a line cap, or a redefined term", () => {
    const dir = fixture({
      "GLOSSARY.md": "# Glossary\n\n- **Order:** A purchase.\n",
      "CONTEXT-MAP.md": `# Map\n\n- ${LEGACY}\n`,
      "starship.config.ts": configFile(
        "Starship.boundaries(), Starship.context({ domainGlossaryMaxLines: 3 }), Starship.sunsets()",
      ),
      [`${LEGACY}/GLOSSARY.md`]:
        "# Legacy\n\n- **Order:** A sale. See [gone](gone.md).\n- **Refund:** Money back.\n",
      "sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path: "**" }], { paths: ["**"] }),
    });
    const { exitCode, stdout } = stepOf(dir, "context");
    expect(exitCode).toBe(1);
    expect(stdout).toContain("✗ context [AGENTS.md]: missing required context-plane file");
    expect(stdout).toContain("broken relative link: gone.md");
    expect(stdout).toContain("4 lines exceeds the 3-line cap");
    expect(stdout).toContain('redefines "Order"');
    expect(stdout).not.toContain("! context");
  });
});

describe("starship init with a sunset waiveLint entry for starship/context", () => {
  const TENANT = "contexts/[tenant]";
  const glossaries = (dir: string, today = TODAY): Readonly<Record<string, boolean>> => {
    expect(runInit(dir, { today }).exitCode).toBe(0);
    return Record.fromEntries(
      Array.map([LEGACY, TENANT, FRESH], (workspace) => [
        workspace,
        existsSync(join(dir, workspace, "GLOSSARY.md")),
      ]),
    );
  };
  const domains = (sunsets: Readonly<Record<string, string>>): string =>
    fixture({
      "starship.config.ts": configFile(CONTEXT_PACKS),
      [`${TENANT}/package.json`]: json({ name: "@acme/tenant" }),
      [`${FRESH}/package.json`]: json({ name: "@acme/new-domain" }),
      ...sunsets,
    });

  test("writes no GLOSSARY.md into a waived domain by glob, directory, or file, and writes one into every other domain", () => {
    for (const { path, legacy, tenant } of [
      { path: "contexts/**", legacy: false, tenant: false },
      { path: LEGACY, legacy: false, tenant: true },
      { path: `./${LEGACY}/`, legacy: false, tenant: true },
      { path: `${LEGACY}/GLOSSARY.md`, legacy: false, tenant: true },
      { path: TENANT, legacy: true, tenant: false },
      { path: `${LEGACY}/src`, legacy: true, tenant: true },
    ]) {
      const dir = domains({ "sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path }]) });
      expect({ path, written: glossaries(dir) }).toEqual({
        path,
        written: { [LEGACY]: legacy, [TENANT]: tenant, [FRESH]: true },
      });
    }
  });

  test("writes the GLOSSARY.md once the entry expires, and when the ledger is missing, invalid, or waives another rule", () => {
    const every = { [LEGACY]: true, [TENANT]: true, [FRESH]: true };
    const waived = ledger([{ rule: CONTEXT_RULE, path: "contexts/**" }]);
    expect(glossaries(domains({ "sunsets.yaml": waived }), EXPIRED)).toEqual(every);
    for (const text of ["[\n", "- id: 1\n", "", ledger([{ rule: EFFECT_RULE, path: LEGACY }])]) {
      expect({ text, written: glossaries(domains({ "sunsets.yaml": text })) }).toEqual({
        text,
        written: every,
      });
    }
    const missing = domains({});
    rmSync(join(missing, "sunsets.yaml"));
    expect(glossaries(missing)).toEqual(every);
  });

  test("reads the ledger Starship.sunsets({ file }) names, and never runs its command triggers", () => {
    const dir = domains({
      "starship.config.ts": configFile(
        'Starship.boundaries(), Starship.context(), Starship.sunsets({ file: "ledgers/sunsets.yaml" })',
      ),
      "ledgers/sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path: "contexts/**" }], {
        trigger: '{ kind: command, run: "touch ran" }',
      }),
    });
    expect(glossaries(dir)).toEqual({ [LEGACY]: false, [TENANT]: false, [FRESH]: true });
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  test("writes the GLOSSARY.md of a domain added under a waived glob, which the check fails too", () => {
    const dir = domains({
      ".gitignore": "node_modules\n",
      "sunsets.yaml": ledger([{ rule: CONTEXT_RULE, path: "contexts/**" }]),
    });
    git(dir, "init", "--quiet", "--initial-branch=main");
    commit(dir, {}, "foundation");
    const added = "contexts/added";
    write(dir, { [`${added}/package.json`]: json({ name: "@acme/added" }) });
    expect(stepOf(dir, "context").stdout).toContain(`✗ context [${added}/GLOSSARY.md]`);
    expect(glossaries(dir)).toEqual({ [LEGACY]: false, [TENANT]: false, [FRESH]: true });
    expect(existsSync(join(dir, added, "GLOSSARY.md"))).toBe(true);
  });
});

describe("waiveLint rule ids", () => {
  test("starship lint passes with waivers for check rules, and keeps them out of the Oxlint config", async () => {
    const dir = fixture({
      "starship.config.ts": configFile(`${EFFECT_PACKS}, Starship.context()`),
      "sunsets.yaml": ledger([
        { rule: EFFECT_RULE, path: "contexts/**" },
        { rule: CONTEXT_RULE, path: "contexts/**" },
      ]),
    });
    expect(checkSetup(dir, { today: TODAY, checkSkills: false }).findings).toEqual([]);
    expect(await runLint(["."], dir)).toBe(0);
  });

  test("rejects a starship rule that neither lint nor a check reads from waiveLint, in setup and in starship lint", () => {
    for (const rule of [
      "starship/tsconfig-floor",
      "starship/tsconfig-strict",
      "starship/glossary-redefinition",
      "starship/unformatted",
      "starship/chat-residue",
      "starship/kind-matrix",
    ]) {
      const dir = fixture({
        "starship.config.ts": configFile(EFFECT_PACKS),
        "sunsets.yaml": ledger([{ rule, path: LEGACY }]),
      });
      const detail = `sunset legacy-contexts waiveLint for ${LEGACY} names ${rule}, which waiveLint cannot waive`;
      const report = checkSetup(dir, { today: TODAY, checkSkills: false });
      expect(report).toMatchObject({
        blocksAll: false,
        blocksLint: true,
        findings: [{ rule: "starship/unhonored-waiver", file: "sunsets.yaml" }],
      });
      expect(report.findings[0]?.detail).toStartWith(detail);
      const checked = stepOf(dir, "ledgers");
      expect(checked.exitCode).toBe(2);
      expect(checked.stdout).toContain(`✗ setup starship/unhonored-waiver: ${detail}`);
      const generated = generateLintConfig(dir, loadStarshipConfig(dir).pipe(Result.getOrThrow));
      expect(Result.isFailure(generated) ? generated.failure : "").toContain(detail);
    }
  });

  test("rejects a directory or glob waiver for oracle/require-oracle-tests, in setup and in starship lint", () => {
    const reason =
      "oracle/require-oracle-tests waivers must list explicit file paths (not directories or globs) so newly created tests cannot hide under a legacy waiver.";
    for (const path of [
      LEGACY,
      `./${LEGACY}/`,
      `${LEGACY}/**`,
      `${LEGACY}/src/*.test.ts`,
      `${LEGACY}/src/inde?.test.ts`,
      `${LEGACY}/src/[ab].test.ts`,
      `${LEGACY}/src/{a,b}.test.ts`,
      `${LEGACY}/src/a.test.ts/`,
      "contexts/[tenant]",
      "!contexts/none.test.ts",
    ]) {
      const dir = fixture({
        "starship.config.ts": configFile(EFFECT_PACKS),
        [`${LEGACY}/src/a.test.ts`]: "export {};\n",
        "contexts/[tenant]/package.json": json({ name: "@acme/tenant" }),
        "sunsets.yaml": ledger([{ rule: ORACLE_TEST_RULE, path }]),
      });
      const report = checkSetup(dir, { today: TODAY, checkSkills: false });
      expect({ path, report }).toMatchObject({
        path,
        report: {
          blocksAll: false,
          blocksLint: true,
          findings: [{ rule: "starship/broad-oracle-test-waiver", file: "sunsets.yaml" }],
        },
      });
      expect(report.findings[0]?.detail).toStartWith(
        `sunset legacy-contexts waiveLint for ${path} covers more than one file: `,
      );
      expect(report.findings[0]?.detail).toEndWith(reason);
      const generated = generateLintConfig(dir, loadStarshipConfig(dir).pipe(Result.getOrThrow));
      expect(Result.isFailure(generated) ? generated.failure : "").toContain(reason);
    }
  });

  test("accepts explicit files for oracle/require-oracle-tests, with literal brackets in the name or a directory", () => {
    const files = [
      `${LEGACY}/src/index.ts`,
      `${LEGACY}/src/[id].test.ts`,
      `${LEGACY}/src/[...slug]/{a}.test.ts`,
    ];
    const dir = fixture({
      "starship.config.ts": configFile(EFFECT_PACKS),
      ...Record.fromEntries(Array.map(files, (file) => [file, "export {};\n"] as const)),
      "sunsets.yaml": ledger(
        Array.map([...files, `./${LEGACY}/src/index.ts`], (path) => ({
          rule: ORACLE_TEST_RULE,
          path,
        })),
      ),
    });
    expect(checkSetup(dir, { today: TODAY, checkSkills: false }).findings).toEqual([]);
    const config = loadStarshipConfig(dir).pipe(Result.getOrThrow);
    expect(generateLintConfig(dir, config).pipe(Result.isSuccess)).toBe(true);
  });

  test("accepts Oxlint rules of every plugin and each check rule it covers", () => {
    const rules = [
      "no-console",
      "starship/io-imports",
      "starship-effect/no-raw-fetch",
      ORACLE_TEST_RULE,
      "starship/dead-file",
      "starship/misnamed-test-file",
      "starship/unused-export",
      "starship/stale-oxlint-config",
      "starship/allowed-markdown",
      EFFECT_RULE,
      CONTEXT_RULE,
    ];
    const dir = fixture({
      "starship.config.ts": configFile(EFFECT_PACKS),
      "sunsets.yaml": ledger(
        Array.map(rules, (rule) => ({
          rule,
          path: rule === ORACLE_TEST_RULE ? `${LEGACY}/src/index.ts` : LEGACY,
        })),
      ),
    });
    expect(checkSetup(dir, { today: TODAY, checkSkills: false }).findings).toEqual([]);
  });
});
