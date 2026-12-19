import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkProse } from "./index.ts";

const EM_DASH = "\u2014";
const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-prose-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("@stacbuild/starship/context checkProse", () => {
  test("dirty fixture fires every prose rule including wrapped paragraphs and table cells", () => {
    const repo = makeRepo({
      "src/view.tsx": `export const label = "No sales yet ${EM_DASH} live";\n`,
      "docs/dirty.md": [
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
      ].join("\n"),
    });

    const report = checkProse(repo);
    expect(report.findings.map((finding) => [finding.file, finding.line, finding.rule])).toEqual([
      ["docs/dirty.md", 3, "chat-residue"],
      ["docs/dirty.md", 5, "placeholder-residue"],
      ["docs/dirty.md", 7, "negative-parallelism"],
      ["docs/dirty.md", 12, "copula-inflation"],
      ["docs/dirty.md", 14, "trailing-analysis"],
      ["docs/dirty.md", 16, "throat-clearing"],
      ["docs/dirty.md", 16, "ai-hype-vocab"],
      ["src/view.tsx", 1, "no-em-dash"],
    ]);
  });

  test("clean fixture skips frontmatter, nested fences, multi-backtick spans, quotes, wrapped words, and vendored skills", () => {
    const repo = makeRepo({
      "docs/clean.md": [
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
      ].join("\n"),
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
    expect(report.findings.map((finding) => [finding.line, finding.rule])).toEqual([
      [3, "ai-hype-vocab"],
    ]);
  });
});
