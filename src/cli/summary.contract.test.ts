import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Array, Option, Order, Result, String } from "effect";
import { parseCheckArgs } from "./check-args.ts";
import type { Files } from "./check-repo.testkit.ts";
import {
  check,
  commit,
  git,
  law,
  OLD_DASH,
  removeRepos,
  repo,
  write,
} from "./check-repo.testkit.ts";
import { workspaceSummary } from "./finding-summary.ts";
import { runCli } from "./index.ts";
import type { SinceFinding } from "./since-findings.ts";

afterEach(removeRepos);

const KIT_ANY = "export const grow = (value: any): number => value;\n";

const APP_ERRORS = Array.join(
  [
    'import { size } from "@acme/kit";',
    "",
    "export const wide: string = size;",
    "export const loose = (value: any): number => value;",
    "export const looser = (value: any): number => value;",
    "debugger;",
    "",
  ],
  "\n",
);

const BROKEN = {
  "packages/kit/src/index.ts": 'export { grow } from "./grow.ts";\nexport const size = 1;\n',
  "packages/kit/src/grow.ts": KIT_ANY,
  "packages/kit/src/ugly.ts": "export   const ugly = 1\n",
  "packages/app/src/index.ts": APP_ERRORS,
  "NOTES.md": OLD_DASH,
} satisfies Files;

const ANY_RULE = "starship/no-explicit-any";

type Run = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

async function lint(cwd: string, ...args: ReadonlyArray<string>): Promise<Run> {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "lint", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

function counts(stdout: string, header: RegExp): ReadonlyMap<string, number> {
  const lines = String.split(stdout, "\n");
  const start = Option.getOrElse(
    Array.findFirstIndex(lines, (line) => header.test(line)),
    () => -1,
  );
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = Option.getOrElse(
    Array.findFirstIndex(rest, (line) => !String.startsWith("  ")(line)),
    () => -1,
  );
  return new Map(
    Array.map(rest.slice(0, end === -1 ? rest.length : end), (line) => {
      const [count = "", name = ""] = String.split(String.trim(line), /\s+/);
      return [name, Number(count)];
    }),
  );
}

const sum = (values: ReadonlyMap<string, number>): number =>
  Array.reduce([...values.values()], 0, (total, value) => total + value);

const errorLines = (stdout: string): number =>
  Array.filter(String.split(stdout, "\n"), (line) => /^\S+:\d+:\d+: error /.test(line)).length;

const verdict = (text: string): string | undefined =>
  String.split(String.trimEnd(text), "\n").at(-1);

const headers = (text: string): ReadonlyArray<string> =>
  Array.filter(String.split(text, "\n"), (line) => /^[✗-] \w+: \d+ new, \d+ inherited$/.test(line));

describe("starship check --summary", () => {
  test("counts each rule and workspace with sample places, and keeps the exit code of a plain check", async () => {
    const root = repo(BROKEN);
    const [plain, summary] = await Promise.all([
      check(root, "--fast"),
      check(root, "--fast", "--summary"),
    ]);

    expect(summary.exitCode).toBe(1);
    expect(plain.exitCode).toBe(1);
    expect(plain.stdout).toContain("$ starship lint");
    expect(plain.stdout).toContain("packages/app/src/index.ts(3,14): error TS2322: ");

    const { stdout } = summary;
    expect(stdout).toContain("✓ setup: valid\n");
    expect(stdout).toContain(
      "✗ typecheck: 1 finding(s)\n  1  TS2322  packages/app/src/index.ts:3\n",
    );
    const unformatted = /✗ format: (\d+) file\(s\) need formatting/.exec(plain.stdout)?.[1];
    expect(unformatted).toBeDefined();
    expect(stdout).toContain(
      `✗ format: ${unformatted} finding(s)\n  ${unformatted}  starship/unformatted  `,
    );
    expect(stdout).toContain(
      "✗ deadcode: 1 finding(s)\n  1  starship/dead-file  packages/kit/src/ugly.ts\n",
    );
    expect(stdout).toMatch(/✗ prose: 1 finding\(s\)\n {2}1 {2}starship\/\S+ {2}NOTES\.md:3\n/);
    expect(stdout).not.toContain("Unexpected");
    expect(stdout).not.toContain("fix:");

    const workspaces = counts(stdout, /^Workspaces with findings: 2 of 2$/);
    expect([...workspaces.keys()].at(-1)).toBe("outside");
    expect(stdout).toMatch(
      new RegExp(`\\n✗ check: failed with ${sum(workspaces)} finding\\(s\\) \\(exit 1\\)\\n$`),
    );
    const [first, second] = [...workspaces.values()];
    expect(first ?? 0).toBeGreaterThanOrEqual(second ?? 0);
  }, 60_000);

  test("passes with one line per step and no workspace table", async () => {
    const root = repo();
    const formatted = Bun.spawnSync([process.execPath, "fmt", "--no-script"], { cwd: root });
    expect(formatted.exitCode).toBe(0);
    const { exitCode, stdout, stderr } = await check(root, "--fast", "--summary", "--only=setup");
    expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
    expect(stderr).toContain("Pass either --fast or --only, not both");

    const passed = await check(root, "--summary", "--only=setup,dag,typecheck,format,lint");
    expect(passed).toEqual({
      exitCode: 0,
      stdout: Array.join(
        [
          "✓ setup: valid",
          "✓ dag: 2 workspace(s), 1 production edge(s), acyclic",
          "✓ typecheck: no findings",
          "✓ format: no findings",
          "✓ lint: no findings",
          "",
          "✓ check: passed",
          "",
        ],
        "\n",
      ),
      stderr: "",
    });
  }, 60_000);

  test("keeps the setup failure, the skipped steps, and exit 2 of a plain check", async () => {
    const root = repo({ "starship.config.ts": "export default 1;\n" });
    const [plain, summary] = await Promise.all([check(root), check(root, "--summary")]);
    expect(summary.exitCode).toBe(plain.exitCode);
    expect(summary.exitCode).toBe(2);
    expect(summary.stdout).toContain(
      "✗ setup: 1 finding(s)\n  1  starship/config  starship.config.ts\n- skipped ",
    );
    expect(summary.stdout).toEndWith("\n✗ check: failed with 1 finding(s) (exit 2)\n");
  });

  test("skips the oracle step after a failure and reports a disabled step like a plain check", async () => {
    const root = repo({ "NOTES.md": OLD_DASH });
    const summary = await check(root, "--summary", "--only=prose,oracle");
    expect(summary.exitCode).toBe(1);
    expect(summary.stdout).toContain(
      "- skipped oracle (prose failed; pass --keep-going to run it anyway)\n",
    );
    const disabled = await check(root, "--summary", "--only=e2e");
    expect(disabled).toEqual(await check(root, "--only=e2e"));
    expect(disabled.exitCode).toBe(1);
  });

  test("counts laws that differ from the lock by package, and keeps the lock directive", async () => {
    const root = repo({ "packages/kit/src/next.oracle.test.ts": law("next-law") });
    const { exitCode, stdout } = await check(root, "--summary", "--only=lock");
    expect(exitCode).toBe(1);
    expect(stdout).toContain(
      "✗ lock: 1 finding(s)\n  1  law change  added law next-law (@acme/kit)",
    );
    expect(stdout).toContain("Do not edit `oracles.lock`");
    expect(stdout).toContain("  1  @acme/kit (packages/kit)\n");
  });

  test("is refused by the synchronous runCli and off by default", () => {
    const refused = runCli(["check", "--summary"], import.meta.dir);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("runCli cannot run --summary; call runCheckCommand");
    expect(Result.getOrThrow(parseCheckArgs([])).summary).toBe(false);
    expect(parseCheckArgs(["--fast", "--summary"]).pipe(Result.getOrThrow)).toMatchObject({
      fast: true,
      summary: true,
    });
  });
});

describe("starship check --summary --since", () => {
  test("counts new and inherited findings of each rule and workspace", async () => {
    const root = repo({
      "packages/kit/src/index.ts": 'export { grow } from "./grow.ts";\nexport const size = 1;\n',
      "packages/kit/src/grow.ts": KIT_ANY,
      "NOTES.md": OLD_DASH,
    });
    write(root, {
      "packages/app/src/index.ts": APP_ERRORS,
      "SLICE.md": "# Slice\n\nNew \u2014 dash.\n",
    });
    const args = ["--only=prose,typecheck,lint", "--since=HEAD"];
    const [plain, summary] = await Promise.all([
      check(root, ...args),
      check(root, "--summary", ...args),
    ]);

    expect(summary.exitCode).toBe(1);
    expect(plain.exitCode).toBe(1);
    const { stdout } = summary;
    expect(verdict(stdout)).toBe(verdict(plain.stdout));
    expect(headers(stdout)).toEqual(headers(plain.stdout));
    expect(headers(stdout)).toHaveLength(3);
    expect(stdout).toMatch(/ {2}1 new, 1 inherited {2}starship\/\S+ {2}SLICE\.md:3, NOTES\.md:3\n/);
    expect(stdout).toContain("  1 new, 0 inherited  TS2322  packages/app/src/index.ts:3\n");
    expect(stdout).toMatch(/ 0 new, \d inherited {2}@acme\/kit \(packages\/kit\)\n/);
    expect(stdout).toContain(" 1 new, 1 inherited  outside every workspace\n");
    expect(stdout).not.toContain("[new]");
    expect(stdout).not.toContain("[inherited]");
    expect(String.split(git(root, "worktree", "list"), "\n")).toHaveLength(1);
  }, 60_000);

  test("exits 0 when every finding is inherited, and passes without a table when there is none", async () => {
    const root = repo({ "NOTES.md": OLD_DASH });
    const inherited = await check(root, "--only=prose", "--summary", "--since=HEAD");
    expect(inherited.exitCode).toBe(0);
    expect(inherited.stdout).toContain(
      "- prose: 0 new, 1 inherited\n  0 new, 1 inherited  starship/",
    );
    expect(inherited.stdout).toMatch(/✓ check: 0 new, 1 inherited since .* still fails/);

    commit(root, { "NOTES.md": "# Notes\n" }, "clean");
    const clean = await check(root, "--only=prose", "--summary", "--since=HEAD");
    expect(clean).toMatchObject({ exitCode: 0, stderr: "" });
    expect(clean.stdout).toEndWith("\n✓ check: passed\n");
    expect(clean.stdout).not.toContain("Workspaces");
  });
});

describe("starship lint --summary", () => {
  test("counts the errors of a plain lint by rule and workspace, from any directory", async () => {
    const root = repo(BROKEN);
    const [plain, summary, nested] = await Promise.all([
      lint(root, "--format=agent"),
      lint(root, "--summary"),
      lint(join(root, "packages/app"), "--summary", "src"),
    ]);
    const total = errorLines(plain.stdout);

    expect(total).toBeGreaterThan(3);
    expect(plain.exitCode).toBe(1);
    expect(summary.exitCode).toBe(1);
    expect(summary.stdout).toMatch(
      new RegExp(`^✗ starship lint: ${total} error\\(s\\) in \\d+ file\\(s\\)\\n`),
    );
    const rules = counts(summary.stdout, /^✗ starship lint: /);
    expect(sum(rules)).toBe(total);
    expect([...rules.values()]).toEqual(
      Array.sort(
        [...rules.values()],
        Order.make<number>((a, b) => (a === b ? 0 : a > b ? -1 : 1)),
      ),
    );
    expect(sum(counts(summary.stdout, /^Workspaces with findings: 2 of 2$/))).toBe(total);
    expect(summary.stdout).not.toContain("Unexpected");

    expect(nested.exitCode).toBe(1);
    expect(nested.stdout).toContain("  1  no-debugger  packages/app/src/index.ts:6\n");
    expect(nested.stdout).toContain("Workspaces with findings: 1 of 2\n");
  }, 60_000);

  test("prints the pass line, and lists warnings that fail --max-warnings", async () => {
    const root = repo();
    const passed = await lint(root, "--summary");
    expect(passed).toMatchObject({ exitCode: 0, stderr: "" });
    expect(passed.stdout).toMatch(/^✓ starship lint: \d+ file\(s\) linted, no errors\n$/);

    write(root, { "packages/kit/src/index.ts": "export const size = 1;\ndebugger;\n" });
    const args = ["--warn=no-debugger", "--max-warnings=0"];
    const warned = await lint(root, "--summary", ...args);
    expect(warned.exitCode).toBe((await lint(root, ...args)).exitCode);
    expect(warned.exitCode).toBe(1);
    expect(warned.stdout).toContain("✗ starship lint: 0 error(s)");
    expect(warned.stdout).toContain(
      "! starship lint: 1 warning(s)\n  1  no-debugger  packages/kit/src/index.ts:2\n",
    );
  }, 60_000);

  test("refuses another report format and keeps exit 2 of a broken config", async () => {
    const root = repo();
    for (const flags of [["--format=json"], ["-f", "json"], ["--list-files"]]) {
      const refused = await lint(root, "--summary", ...flags);
      expect(refused).toMatchObject({ exitCode: 1, stdout: "" });
      expect(refused.stderr).toContain("starship lint: --summary prints its own report");
    }
    expect((await lint(root, "--summary", "--help")).stdout).toContain("--summary");

    write(root, { "starship.config.ts": "export default 1;\n" });
    const broken = await lint(root, "--summary");
    expect(broken.exitCode).toBe(2);
    expect(broken.stderr).toContain("starship/config");
    expect(broken.stdout).toBe(
      "✗ starship lint: exited 2 without a finding; fix the problem it printed\n",
    );
  }, 60_000);
});

describe("the workspace table", () => {
  test("shows the 20 workspaces with the most findings and adds up the rest", () => {
    const workspaces = globalThis.Array.from({ length: 30 }, (_, at) => ({
      name: `@acme/p${at}`,
      dir: `packages/p${at}`,
    }));
    const findings = Array.flatMap(workspaces.slice(0, 25), ({ dir }, at) =>
      globalThis.Array.from({ length: at + 1 }, (_, line): SinceFinding => ({
        step: "lint",
        rule: ANY_RULE,
        group: dir,
        file: `${dir}/src/index.ts`,
        line,
        message: "any",
      })),
    );
    const lines = workspaceSummary([{ fresh: findings, inherited: [] }], workspaces, false);
    expect(lines).toHaveLength(22);
    expect(lines[0]).toBe("Workspaces with findings: 25 of 30, top 20");
    expect(lines[1]).toBe("  25  @acme/p24 (packages/p24)");
    expect(lines.at(-1)).toBe("  15  in 5 more workspace(s)");
  });
});
