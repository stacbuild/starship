import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Order, Result, Schema, String } from "effect";
import { addedFiles } from "./added-files.ts";
import { check, commit, git, removeRepos, repo, write } from "./check-repo.testkit.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

afterEach(removeRepos);

const TODAY_ENTRY = {
  reason: "The kit moves next.",
  trigger: { kind: "state", check: "Moved" },
  expires: "2099-01-01",
  remove: "Move the kit.",
  owner: "alice",
};

const json = (value: unknown): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(value),
  );

type Waiver = { readonly rule: string; readonly path: string };

const ledger = (...waiveLint: ReadonlyArray<Waiver>): string =>
  json([{ id: "legacy", paths: ["packages"], ...TODAY_ENTRY, waiveLint }]);

const config = (...packs: ReadonlyArray<unknown>): string =>
  `export default ${json({
    workspaces: {
      packages: { "@acme/kit": { kind: "tooling" }, "@acme/app": { kind: "tooling" } },
    },
    packs: [{ pack: "boundaries" }, { pack: "sunsets" }, ...packs],
  })};\n`;

const LINT_CONFIG = config({ pack: "oxlint", rules: { "no-debugger": "error" } });
const BAD = "debugger;\nexport const page = 1;\n";
const LEGACY = "packages/kit/src/legacy";
const OLD = `${LEGACY}/old.ts`;
const WAIVED = { rule: "no-debugger", path: `${LEGACY}/**` };

const Report = Schema.fromJsonString(
  Schema.Struct({ diagnostics: Schema.Array(Schema.Struct({ filename: Schema.String })) }),
);

async function lintHits(root: string): Promise<ReadonlyArray<string>> {
  const child = Bun.spawn(
    [process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), "lint", "--format=json"],
    { cwd: root, stdout: "pipe", stderr: "ignore" },
  );
  const [text, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  const { diagnostics } = Schema.decodeResult(Report)(text).pipe(Result.getOrThrow);
  expect(exitCode).toBe(diagnostics.length === 0 ? 0 : 1);
  return Array.sort(
    Array.map(diagnostics, ({ filename }) => filename),
    Order.String,
  );
}

const lintRepo = (...waivers: ReadonlyArray<Waiver>): string =>
  repo({
    "starship.config.ts": LINT_CONFIG,
    "sunsets.yaml": ledger(...waivers),
    [OLD]: BAD,
  });

const sorted = (root: string, base?: string): ReadonlyArray<string> =>
  Array.sort([...addedFiles(root, base)()], Order.String);

const steps = (...rules: ReadonlyArray<string>): string =>
  ledger(...Array.map(rules, (rule) => ({ rule, path: "packages/kit/**" })));

describe("the files a repository added", () => {
  test("lists untracked, staged, and intent-to-add files one by one, and no edited, renamed, or ignored file", () => {
    const root = repo({ [OLD]: BAD, "packages/kit/src/moved.ts": "export const moved = 1;\n" });
    expect(sorted(root)).toEqual([]);
    write(root, {
      [OLD]: "export const page = 2;\n",
      "packages/kit/src/fresh dir/ünt racked.ts": BAD,
      "packages/kit/src/staged.ts": BAD,
      "packages/kit/src/intent.ts": BAD,
    });
    git(root, "mv", "packages/kit/src/moved.ts", `${LEGACY}/moved.ts`);
    git(root, "add", "packages/kit/src/staged.ts");
    git(root, "add", "--intent-to-add", "packages/kit/src/intent.ts");
    git(root, "config", "status.showUntrackedFiles", "no");
    expect(sorted(root)).toEqual([
      "packages/kit/src/fresh dir/ünt racked.ts",
      "packages/kit/src/intent.ts",
      "packages/kit/src/staged.ts",
    ]);
  });

  test("adds the files committed since a base, relative to a root below the top of the git repository", () => {
    const root = repo();
    const base = git(root, "rev-parse", "HEAD");
    commit(root, { "packages/kit/src/later.ts": BAD }, "later");
    write(root, { "packages/kit/src/now.ts": BAD, "packages/app/src/other.ts": BAD });
    const kit = join(root, "packages/kit");
    expect(sorted(kit)).toEqual(["src/now.ts"]);
    expect(sorted(kit, base)).toEqual(["src/later.ts", "src/now.ts"]);
  });

  test("is empty outside a git repository", () => {
    const root = repo({ [OLD]: BAD });
    rmSync(join(root, ".git"), { recursive: true });
    expect(sorted(root)).toEqual([]);
  });
});

describe("starship lint with a directory waiver", () => {
  test("keeps the tracked file waived and fails an untracked and a staged file beside it, until each is committed", async () => {
    const root = lintRepo(WAIVED);
    expect(await lintHits(root)).toEqual([]);
    write(root, { [`${LEGACY}/new.ts`]: BAD, [`${LEGACY}/[id]/staged.ts`]: BAD });
    git(root, "add", `${LEGACY}/[id]/staged.ts`);
    expect(await lintHits(root)).toEqual([`${LEGACY}/[id]/staged.ts`, `${LEGACY}/new.ts`]);
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--no-gpg-sign", "--message", "new");
    expect(await lintHits(root)).toEqual([]);
  });

  test("reads a bare directory and a single-star glob the same way, and still waives a new file an entry names", async () => {
    const named = `${LEGACY}/[id].ts`;
    for (const path of [LEGACY, "packages/*/src/legacy/*.ts"]) {
      const root = lintRepo({ rule: "no-debugger", path }, { rule: "no-debugger", path: named });
      write(root, { [`${LEGACY}/new.ts`]: BAD, [named]: BAD });
      expect({ path, hits: await lintHits(root) }).toEqual({ path, hits: [`${LEGACY}/new.ts`] });
    }
  });

  test("check --since fails a file committed after the base, and a check without it does not guess one", async () => {
    const root = lintRepo(WAIVED);
    const base = git(root, "rev-parse", "HEAD");
    commit(root, { [`${LEGACY}/committed.ts`]: BAD }, "committed");

    expect((await check(root, "--only=lint")).exitCode).toBe(0);
    const since = await check(root, "--only=lint", "--since", base);
    expect(since.exitCode).toBe(1);
    expect(since.stdout).toContain("✗ lint: 1 new, 0 inherited\n");
    expect(since.stdout).toContain(`[new] ${LEGACY}/committed.ts:1`);
    expect(since.stdout).not.toContain(OLD);
  }, 60_000);
});

describe("check steps with a directory waiver", () => {
  test("deadcode and allowed-markdown fail on an added file and warn on a tracked one, by status and by --since", async () => {
    const root = repo({
      "starship.config.ts": config({ pack: "deadCode" }, { pack: "context" }),
      "sunsets.yaml": steps("starship/dead-file", "starship/allowed-markdown"),
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n",
      "GLOSSARY.md": "# Glossary\n",
      [OLD]: "export const old = 1;\n",
      "packages/kit/OLD.md": "# Old\n",
    });
    const base = git(root, "rev-parse", "HEAD");
    expect((await check(root, "--only=deadcode,context")).exitCode).toBe(0);

    write(root, {
      [`${LEGACY}/new.ts`]: "export const fresh = 1;\n",
      "packages/kit/NEW.md": "# New\n",
    });
    const added = await check(root, "--only=deadcode,context");
    expect(added.exitCode).toBe(1);
    for (const line of [
      `! deadcode [${OLD}] (starship/dead-file)`,
      `✗ deadcode [${LEGACY}/new.ts] (starship/dead-file)`,
      "! context [packages/kit/OLD.md] (starship/allowed-markdown)",
      "✗ context [packages/kit/NEW.md] (starship/allowed-markdown)",
    ]) {
      expect(added.stdout).toContain(line);
    }

    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--no-gpg-sign", "--message", "new");
    expect((await check(root, "--only=deadcode,context")).exitCode).toBe(0);
    const since = await check(root, "--only=deadcode,context", "--since", base);
    expect(since.exitCode).toBe(1);
    expect(since.stdout).toContain("✗ deadcode: 1 new, 0 inherited\n");
    expect(since.stdout).toContain("✗ context: 1 new, 0 inherited\n");
  }, 60_000);

  test("an entry that names the added file keeps waiving it", async () => {
    const file = `${LEGACY}/new.ts`;
    const root = repo({
      "starship.config.ts": config({ pack: "deadCode" }),
      "sunsets.yaml": ledger({ rule: "starship/dead-file", path: file }),
    });
    write(root, { [file]: "export const fresh = 1;\n" });
    const { exitCode, stdout } = await check(root, "--only=deadcode");
    expect(stdout).toContain(`! deadcode [${file}] (starship/dead-file)`);
    expect(exitCode).toBe(0);
  });

  test("the setup step fails an added .oxlintrc.json that a glob would waive", async () => {
    const root = repo({
      "starship.config.ts": LINT_CONFIG,
      "sunsets.yaml": ledger({
        rule: "starship/stale-oxlint-config",
        path: "packages/*/.oxlintrc.json",
      }),
      "packages/kit/.oxlintrc.json": "{}\n",
    });
    expect((await check(root, "--only=setup")).exitCode).toBe(0);
    write(root, { "packages/app/.oxlintrc.json": "{}\n" });
    const { exitCode, stdout } = await check(root, "--only=setup");
    expect(exitCode).toBe(1);
    expect(stdout).toContain("stale Oxlint config packages/app/.oxlintrc.json");
    expect(stdout).not.toContain("stale Oxlint config packages/kit/.oxlintrc.json");
  });

  test("context and tsconfig-effect-plugin fail on a workspace whose package.json or tsconfig.json was added", async () => {
    const rules = ["starship/context", "starship/tsconfig-effect-plugin"];
    const root = repo({
      "starship.config.ts": String.replaceAll(
        '"tooling"',
        '"domain"',
      )(config({ pack: "tsconfig" }, { pack: "effect" }, { pack: "context" })),
      "sunsets.yaml": ledger(...Array.map(rules, (rule) => ({ rule, path: "packages/**" }))),
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n",
      "GLOSSARY.md": "# Glossary\n",
    });
    expect((await check(root, "--only=tsconfig,context")).exitCode).toBe(0);
    mkdirSync(join(root, "aside"));
    renameSync(join(root, "packages/app"), join(root, "aside/app"));
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--no-gpg-sign", "--message", "aside");
    renameSync(join(root, "aside/app"), join(root, "packages/app"));
    writeFileSync(join(root, "packages/app/src/index.ts"), "export const wide = 1;\n");

    const { exitCode, stdout } = await check(root, "--only=tsconfig,context");
    expect(exitCode).toBe(1);
    for (const line of [
      "! tsconfig [packages/kit/tsconfig.json] (starship/tsconfig-effect-plugin)",
      "✗ tsconfig starship/tsconfig-effect-plugin: packages/app/tsconfig.json",
      "! context [packages/kit/GLOSSARY.md] (starship/context)",
      "✗ context [packages/app/GLOSSARY.md] (starship/context)",
      "✗ context [CONTEXT-MAP.md] (starship/context): domain workspace `packages/app`",
      "! context [CONTEXT-MAP.md] (starship/context): domain workspace `packages/kit`",
    ]) {
      expect(stdout).toContain(line);
    }
  });
});
