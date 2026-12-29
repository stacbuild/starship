import { Array, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompiledWorkspace } from "../core/index.ts";
import { checkContext } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NONE = { workspaces: [] };

const policy = (...workspaces: ReadonlyArray<CompiledWorkspace>) => ({ workspaces });

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-context-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("@stacbuild/starship/context", () => {
  test("passes with nested workspace directories, exact domain names, and encoded/angle links", () => {
    const repo = makeRepo({
      "AGENTS.md": Array.join(
        [
          "# Repo",
          "Read [CONTEXT-MAP.md](CONTEXT-MAP.md), [GLOSSARY.md](GLOSSARY.md#core), and [Spec](docs/My%20Spec.md).",
          "Angle link: [Root](</GLOSSARY.md>), inline sample `[fake](missing.md)`.",
        ],
        "\n",
      ),
      "CONTEXT-MAP.md": "# Map\n- `packages/core/billing`\n- [AGENTS.md](AGENTS.md)\n",
      "GLOSSARY.md": "# Glossary\n- **Account**: Tenant.\n",
      "docs/My Spec.md": "# Spec\n",
      "packages/core/billing/CONTEXT.md":
        "# Billing\nSee [glossary][g].\n\n[g]: ../../../GLOSSARY.md\n",
    });

    const report = checkContext(
      repo,
      policy(
        { name: "@acme/billing", dir: "packages/core/billing", kind: "domain" },
        { name: "@acme/stripe", dir: "packages/core/stripe", kind: "vendor" },
        { name: "@acme/model", dir: "packages/core/model", kind: "shared" },
      ),
    );
    expect(report.findings).toEqual([]);
    expect(report.checkedFiles).toEqual([
      "AGENTS.md",
      "CONTEXT-MAP.md",
      "GLOSSARY.md",
      "packages/core/billing/CONTEXT.md",
      "docs/My Spec.md",
    ]);
  });

  test("checks a root domain workspace's CONTEXT.md at the repository root", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n- `@acme/solo`\n",
      "GLOSSARY.md": "# Glossary\n",
    });
    const solo = policy({ name: "@acme/solo", dir: ".", kind: "domain" });
    expect(Array.map(checkContext(repo, solo).findings, (finding) => finding.file)).toEqual([
      "CONTEXT.md",
    ]);
    writeFileSync(join(repo, "CONTEXT.md"), "# Solo\n");
    const report = checkContext(repo, solo);
    expect(report.findings).toEqual([]);
    expect(report.checkedFiles).toEqual([
      "AGENTS.md",
      "CONTEXT-MAP.md",
      "GLOSSARY.md",
      "CONTEXT.md",
    ]);
  });

  test("fails when required files are missing or exceed line caps", () => {
    const repo = makeRepo({
      "AGENTS.md": Array.join(
        globalThis.Array.from({ length: 155 }, (_, i) => `line ${i + 1}`),
        "\n",
      ),
      "CONTEXT-MAP.md": "# Map\n",
    });

    const report = checkContext(repo, NONE);
    expect(Array.map(report.findings, (finding) => [finding.file, finding.level])).toEqual([
      ["AGENTS.md", "fail"],
      ["GLOSSARY.md", "fail"],
    ]);
    expect(report.findings[0]?.detail).toContain("155 lines exceeds the 150-line cap");
  });

  test("warns from 90% of the CONTEXT.md cap, fails over it, and tells the agent to move detail out instead of deleting new rules", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n- `packages/library`\n",
      "GLOSSARY.md": "# Glossary\n",
      "packages/library/CONTEXT.md": "# Library\n",
    });
    const library = policy({ name: "@acme/library", dir: "packages/library", kind: "domain" });
    const at = (lines: number, domainGlossaryMaxLines?: number) => {
      writeFileSync(join(repo, "packages/library/CONTEXT.md"), String.repeat(lines)("- A rule.\n"));
      return checkContext(repo, library, { domainGlossaryMaxLines }).findings;
    };

    expect(at(269)).toEqual([]);
    expect(at(270)).toMatchObject([
      { level: "warn", detail: "270 of 300 lines used, close to the 300-line cap" },
    ]);
    expect(at(300)).toMatchObject([{ level: "warn", file: "packages/library/CONTEXT.md" }]);
    const over = at(301);
    expect(over).toMatchObject([{ level: "fail", detail: "301 lines exceeds the 300-line cap" }]);
    expect(over[0]?.fix).toContain("into a companion doc");
    expect(over[0]?.fix).toContain("Keep the rules you just added");
    expect(at(301, 400)).toEqual([]);
    expect(at(360, 400)).toMatchObject([{ level: "warn" }]);
  });

  test("fails on broken inline, reference, and repo-escaping links while ignoring code blocks", () => {
    const repo = makeRepo({
      "AGENTS.md": Array.join(
        [
          "# Repo",
          "External: [Example](https://example.com/not-local)",
          "~~~md",
          "[fake](does-not-exist-in-tilde-fence.md)",
          "```",
          "[also-fake](still-inside-tilde-fence.md)",
          "~~~",
          "Broken inline: [Missing](docs/missing.md)",
          "Broken ref: [Ref][bad]",
          "Escapes root: [Out](../../outside.md)",
          "",
          "[bad]: docs/nope.md",
        ],
        "\n",
      ),
      "CONTEXT-MAP.md": "# Map\n",
      "GLOSSARY.md": "# Glossary\n",
    });

    const report = checkContext(repo, NONE);
    expect(Array.map(report.findings, (finding) => finding.detail)).toEqual([
      "broken relative link: docs/missing.md",
      "relative link escapes repository root: ../../outside.md",
      "broken relative link: docs/nope.md",
    ]);
  });

  test("checks relative links in README.md and every docs/**/*.md file, skipping dot and node_modules directories", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n",
      "GLOSSARY.md": "# Glossary\n",
      "README.md": "# Repo\nSee [the guide](docs/guide.md) and [setup](docs/setup.md).\n",
      "docs/guide.md":
        "# Guide\nBack to [the readme](../README.md) and [the API](reference/api.md).\n",
      "docs/reference/api.md": "# API\nSee [the code](../../src/index.ts).\n",
      "docs/reference/empty.md": "",
      "docs/notes.txt": "[not markdown](missing.md)\n",
      "docs/.cache/page.md": "[skipped](missing.md)\n",
      "docs/node_modules/pkg/README.md": "[skipped](missing.md)\n",
    });

    const report = checkContext(repo, NONE);
    expect(report.checkedFiles).toEqual([
      "AGENTS.md",
      "CONTEXT-MAP.md",
      "GLOSSARY.md",
      "README.md",
      "docs/guide.md",
      "docs/reference/api.md",
      "docs/reference/empty.md",
    ]);
    expect(Array.map(report.findings, (finding) => [finding.file, finding.detail])).toEqual([
      ["README.md", "broken relative link: docs/setup.md"],
      ["docs/reference/api.md", "broken relative link: ../../src/index.ts"],
    ]);

    writeFileSync(join(repo, "docs/guide.md"), "# Guide\nSee [outside](../../outside.md).\n");
    expect(Array.map(checkContext(repo, NONE).findings, (finding) => finding.detail)).toContain(
      "relative link escapes repository root: ../../outside.md",
    );
  });

  test("does not allow substring match (`packages/billing-admin`) to satisfy `packages/billing`", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n- `packages/billing-admin`\n",
      "GLOSSARY.md": "# Glossary\n",
      "packages/billing/CONTEXT.md": "# Billing\n",
    });

    const report = checkContext(
      repo,
      policy({ name: "@acme/billing", dir: "packages/billing", kind: "domain", db: "billing" }),
    );
    expect(Array.map(report.findings, (finding) => [finding.file, finding.detail])).toEqual([
      ["CONTEXT-MAP.md", "domain workspace `packages/billing` is missing from CONTEXT-MAP.md"],
    ]);
  });

  test("requires CONTEXT.md and a CONTEXT-MAP.md row for every vendor that owns a db slice, and none for stateless vendors", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n- `packages/payments`\n",
      "GLOSSARY.md": "# Glossary\n",
    });

    const report = checkContext(
      repo,
      policy(
        { name: "@acme/ledger", dir: "packages/ledger", kind: "vendor", db: "ledger" },
        { name: "@acme/payments", dir: "packages/payments", kind: "vendor" },
      ),
    );
    expect(Array.map(report.findings, (finding) => [finding.file, finding.detail])).toEqual([
      ["packages/ledger/CONTEXT.md", "missing required context-plane file"],
      ["CONTEXT-MAP.md", "vendor workspace `packages/ledger` is missing from CONTEXT-MAP.md"],
    ]);
  });
});
