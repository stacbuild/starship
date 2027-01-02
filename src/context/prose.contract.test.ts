import { Array, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckProseOptions } from "./index.ts";
import { checkProse } from "./index.ts";

const EM_DASH = "\u2014";
const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-prose-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function git(cwd: string, args: ReadonlyArray<string>): void {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "pipe" });
  expect(proc.exitCode, proc.stderr.toString("utf8")).toBe(0);
}

function locations(
  files: Record<string, string | Uint8Array>,
  options: CheckProseOptions = {},
): ReadonlyArray<readonly [string, number, string]> {
  return Array.map(
    checkProse(makeRepo(files), options).findings,
    (finding) => [finding.file, finding.line, finding.rule] as const,
  );
}

describe("@stacbuild/starship/context checkProse", () => {
  test("dirty fixture fires every prose rule including wrapped paragraphs and table cells", () => {
    const repo = makeRepo({
      "src/view.tsx": `export const label = "No sales yet ${EM_DASH} live";\n`,
      "docs/dirty.md": Array.join(
        [
          "# Dirty doc",
          "",
          "Great question! Here is the answer.",
          "",
          "[Insert architecture diagram here]",
          "",
          "This design is not just fast for reads",
          "but reliable under load.",
          "",
          "| Column | Note |",
          "| --- | --- |",
          "| adapter | The adapter serves as the sole client. |",
          "",
          "The worker retries failed jobs, ensuring eventual consistency.",
          "",
          "Moreover, it plays well like a seamless tapestry.",
        ],
        "\n",
      ),
    });

    const report = checkProse(repo);
    expect(
      Array.map(report.findings, (finding) => [finding.file, finding.line, finding.rule]),
    ).toEqual([
      ["docs/dirty.md", 3, "starship/chat-residue"],
      ["docs/dirty.md", 5, "starship/placeholder-residue"],
      ["docs/dirty.md", 7, "starship/negative-parallelism"],
      ["docs/dirty.md", 12, "starship/copula-inflation"],
      ["docs/dirty.md", 14, "starship/trailing-analysis"],
      ["docs/dirty.md", 16, "starship/throat-clearing"],
      ["docs/dirty.md", 16, "starship/ai-hype-vocab"],
      ["src/view.tsx", 1, "starship/no-em-dash"],
    ]);
  });

  test("clean fixture skips frontmatter, nested fences, multi-backtick spans, quotes, wrapped words, and vendored skills", () => {
    const repo = makeRepo({
      "docs/clean.md": Array.join(
        [
          "---",
          "title: Additionally, serves as frontmatter",
          "---",
          "",
          "# Clean engineering doc",
          "",
          "Error: the critical section protects `` `serves as` `` and `delve` tokens.",
          'Never write "serves as" or \u201cnot just X, but Y\u201d in docs.',
          "~~~md",
          "```",
          "Additionally, this nested fenced example serves as a seamless tapestry.",
          "```",
          "~~~",
          "",
          "The service tracks the",
          "Overall budget for each partner and accepts host, port, and timeout parameters.",
        ],
        "\n",
      ),
      "src/build/notes.md": "# Build module notes\nPlain text inside src/build.\n",
      ".agents/skills/vendor/SKILL.md": `External skill ${EM_DASH} serves as a seamless tapestry.\n`,
    });

    const report = checkProse(repo);
    expect(report.scannedFiles).toBe(2);
    expect(report.findings).toEqual([]);
  });

  test("does not skip a markdown file starting with a horizontal rule `---` without closing frontmatter", () => {
    const repo = makeRepo({
      "docs/hr.md": "---\n\nWe delve into details.\n",
    });

    const report = checkProse(repo);
    expect(Array.map(report.findings, (finding) => [finding.line, finding.rule])).toEqual([
      [3, "starship/ai-hype-vocab"],
    ]);
  });

  test("flags em-dashes in every text file and runs the markdown rules only on markdown", () => {
    const repo = makeRepo({
      "src/theme.css": `a::before { content: "x ${EM_DASH} y"; }\n`,
      "db/0001_init.sql": `-- orders ${EM_DASH} paid\nselect 1;\n`,
      "scripts/release": `#!/bin/sh\necho "done ${EM_DASH} ok"\n`,
      "wrangler.toml": `name = "api ${EM_DASH} prod"\n`,
      "public/index.html": `<p>Lead ${EM_DASH} line</p>\n`,
      "src/copy.ts": 'export const copy = "Moreover, a seamless tapestry, ensuring delight.";\n',
      "notes.txt": "Great question! We delve into it.\n",
    });

    const report = checkProse(repo);
    expect(
      Array.map(report.findings, (finding) => [finding.file, finding.line, finding.rule]),
    ).toEqual([
      ["db/0001_init.sql", 1, "starship/no-em-dash"],
      ["public/index.html", 1, "starship/no-em-dash"],
      ["scripts/release", 2, "starship/no-em-dash"],
      ["src/theme.css", 1, "starship/no-em-dash"],
      ["wrangler.toml", 1, "starship/no-em-dash"],
    ]);
    expect([report.scannedFiles, report.markdownFiles]).toEqual([7, 0]);
  });

  test("skips symlinks and files with a NUL byte in their first 8,000 bytes", () => {
    const outside = makeRepo({ "outside.md": `Linked ${EM_DASH} prose.\n` });
    const repo = makeRepo({
      "docs/real.md": "# Real doc\n",
      "assets/logo.png": Uint8Array.of(0x89, 0x50, 0x00, ...new TextEncoder().encode(EM_DASH)),
      "data/late-nul.txt": `${String.repeat(8000)("a")}\0\nx ${EM_DASH} y\n`,
    });
    symlinkSync(join(outside, "outside.md"), join(repo, "docs/linked.md"));
    symlinkSync(outside, join(repo, "linked-dir"));

    const walked = checkProse(repo);
    const listed = checkProse(repo, {
      files: ["assets/logo.png", "data/late-nul.txt", "docs/linked.md", "docs/real.md"],
    });
    for (const report of [walked, listed]) {
      expect(Array.map(report.findings, (finding) => [finding.file, finding.line])).toEqual([
        ["data/late-nul.txt", 2],
      ]);
      expect([report.scannedFiles, report.markdownFiles]).toEqual([2, 1]);
    }
  });

  test("exclude globs add to the default exclusions without replacing them", () => {
    const files = {
      "changes/2026-01.md": `Release ${EM_DASH} notes.\n`,
      "fixtures/copy/a.ts": `export const a = "${EM_DASH}";\n`,
      "fixtures/copy/b.css": `b::after { content: "${EM_DASH}"; }\n`,
      "src/kept.ts": `export const kept = "${EM_DASH}";\n`,
      "node_modules/pkg/index.js": `module.exports = "${EM_DASH}";\n`,
      "packages/a/node_modules/x.js": `module.exports = "${EM_DASH}";\n`,
      ".agents/skills/vendor/SKILL.md": `Vendored ${EM_DASH} skill.\n`,
      ".claude/skills/vendor/SKILL.md": `Vendored ${EM_DASH} skill.\n`,
      ".codex/skills/vendor/SKILL.md": `Vendored ${EM_DASH} skill.\n`,
      "dist/out.js": `export const out = "${EM_DASH}";\n`,
      "packages/a/dist/out.js": `export const nestedOut = "${EM_DASH}";\n`,
      "apps/web/.output/server.js": `export const server = "${EM_DASH}";\n`,
      "build/out.js": `export const rootBuild = "${EM_DASH}";\n`,
      "coverage/lcov.txt": `${EM_DASH}\n`,
      "bun.lock": `{ "name": "${EM_DASH}" }\n`,
    };

    expect(locations(files)).toEqual([
      ["changes/2026-01.md", 1, "starship/no-em-dash"],
      ["fixtures/copy/a.ts", 1, "starship/no-em-dash"],
      ["fixtures/copy/b.css", 1, "starship/no-em-dash"],
      ["src/kept.ts", 1, "starship/no-em-dash"],
    ]);
    expect(locations(files, { exclude: ["changes", "fixtures/**/*.ts"] })).toEqual([
      ["fixtures/copy/b.css", 1, "starship/no-em-dash"],
      ["src/kept.ts", 1, "starship/no-em-dash"],
    ]);
  });

  test("scans only the files the caller lists and still applies the default exclusions", () => {
    const repo = makeRepo({
      "src/listed.ts": `export const listed = "${EM_DASH}";\n`,
      "src/unlisted.ts": `export const unlisted = "${EM_DASH}";\n`,
      "dist/listed.js": `export const built = "${EM_DASH}";\n`,
    });

    const report = checkProse(repo, { files: ["src/listed.ts", "dist/listed.js", "missing.md"] });
    expect(Array.map(report.findings, (finding) => [finding.file, finding.line])).toEqual([
      ["src/listed.ts", 1],
    ]);
    expect(report.scannedFiles).toBe(1);
  });

  test("lists files through git, including untracked files and honoring .gitignore", () => {
    const repo = makeRepo({
      ".gitignore": "ignored.md\n",
      "tracked.md": `Tracked ${EM_DASH} doc.\n`,
      "untracked.md": `Untracked ${EM_DASH} doc.\n`,
      "ignored.md": `Ignored ${EM_DASH} doc.\n`,
    });
    git(repo, ["init", "--quiet"]);
    git(repo, ["add", "tracked.md"]);

    expect(Array.map(checkProse(repo).findings, (finding) => finding.file)).toEqual([
      "tracked.md",
      "untracked.md",
    ]);
  });
});
