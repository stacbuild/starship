import { Array, Option, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompiledWorkspace } from "../core/index.ts";
import type { ContextReport } from "./index.ts";
import { checkContext } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NONE = { workspaces: [] };

const policy = (...workspaces: ReadonlyArray<CompiledWorkspace>) => ({ workspaces });

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
}

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-context-"));
  dirs.push(dir);
  write(dir, files);
  return dir;
}

const BASE = {
  "AGENTS.md": "# Repo\n",
  "CONTEXT-MAP.md": "# Map\n",
  "GLOSSARY.md": "# Glossary\n",
};

const strays = ({ findings }: ContextReport): ReadonlyArray<string> =>
  Array.flatMap(findings, ({ rule, file }) => (rule === "starship/allowed-markdown" ? [file] : []));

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
      "packages/core/billing/GLOSSARY.md":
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
      "packages/core/billing/GLOSSARY.md",
      "docs/My Spec.md",
    ]);
  });

  test("reads the root GLOSSARY.md once as the glossary of a root domain workspace, and still requires its map row", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n- `@acme/solo`\n",
      "GLOSSARY.md": "# Glossary\n\n- **Order:** A purchase.\n",
    });
    const solo = policy({ name: "@acme/solo", dir: ".", kind: "domain" });
    const report = checkContext(repo, solo);
    expect(report.findings).toEqual([]);
    expect(report.checkedFiles).toEqual(["AGENTS.md", "CONTEXT-MAP.md", "GLOSSARY.md"]);

    writeFileSync(join(repo, "CONTEXT-MAP.md"), "# Map\n");
    expect(Array.map(checkContext(repo, solo).findings, (finding) => finding.file)).toEqual([
      "CONTEXT-MAP.md",
    ]);
    rmSync(join(repo, "GLOSSARY.md"));
    expect(Array.map(checkContext(repo, solo).findings, (finding) => finding.file)).toEqual([
      "GLOSSARY.md",
      "CONTEXT-MAP.md",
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

  test("warns from 90% of the GLOSSARY.md cap, fails over it, and tells the agent to move detail out instead of deleting new rules", () => {
    const repo = makeRepo({
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n- `packages/library`\n",
      "GLOSSARY.md": "# Glossary\n",
      "packages/library/GLOSSARY.md": "# Library\n",
    });
    const library = policy({ name: "@acme/library", dir: "packages/library", kind: "domain" });
    const at = (lines: number, domainGlossaryMaxLines?: number) => {
      writeFileSync(
        join(repo, "packages/library/GLOSSARY.md"),
        String.repeat(lines)("- A rule.\n"),
      );
      return checkContext(repo, library, { domainGlossaryMaxLines }).findings;
    };

    expect(at(269)).toEqual([]);
    expect(at(270)).toMatchObject([
      { level: "warn", detail: "270 of 300 lines used, close to the 300-line cap" },
    ]);
    expect(at(300)).toMatchObject([{ level: "warn", file: "packages/library/GLOSSARY.md" }]);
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
      "packages/billing/GLOSSARY.md": "# Billing\n",
    });

    const report = checkContext(
      repo,
      policy({ name: "@acme/billing", dir: "packages/billing", kind: "domain", db: "billing" }),
    );
    expect(Array.map(report.findings, (finding) => [finding.file, finding.detail])).toEqual([
      ["CONTEXT-MAP.md", "domain workspace `packages/billing` is missing from CONTEXT-MAP.md"],
    ]);
  });

  test("requires GLOSSARY.md and a CONTEXT-MAP.md row for every vendor that owns a db slice, and none for stateless vendors", () => {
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
      ["packages/ledger/GLOSSARY.md", "missing required context-plane file"],
      ["CONTEXT-MAP.md", "vendor workspace `packages/ledger` is missing from CONTEXT-MAP.md"],
    ]);
  });

  test("requires no GLOSSARY.md for shared, service, ui, platform, and tooling packages, and rejects one there", () => {
    const kinds = ["shared", "service", "ui", "platform", "tooling"] as const;
    const repo = makeRepo(BASE);
    const others = policy(
      ...Array.map(kinds, (kind) => ({ name: `@acme/${kind}`, dir: `packages/${kind}`, kind })),
    );
    expect(checkContext(repo, others).findings).toEqual([]);

    write(repo, { "packages/shared/GLOSSARY.md": "# Shared\n" });
    expect(strays(checkContext(repo, others))).toEqual(["packages/shared/GLOSSARY.md"]);
  });
});

describe("starship/allowed-markdown", () => {
  test("passes the GLOSSARY.md of any workspace that holds oracle files or that featuresFrom names, and of no other", () => {
    const kit: CompiledWorkspace = { name: "@acme/kit", dir: "packages/kit", kind: "tooling" };
    const workspaces: ReadonlyArray<CompiledWorkspace> = [
      { name: "@acme/stripe", dir: "packages/stripe", kind: "vendor" },
      { name: "@acme/model", dir: "packages/model", kind: "shared" },
      { name: "@acme/ids", dir: "packages/ids", kind: "shared" },
      { name: "@acme/ids-web", dir: "packages/ids/web", kind: "shared" },
      kit,
    ];
    const repo = makeRepo({
      ...BASE,
      "packages/stripe/src/charge.oracle.test.ts": "",
      "packages/stripe/GLOSSARY.md": "# Stripe\n",
      "packages/model/deep/money.oracle.test.tsx": "",
      "packages/model/GLOSSARY.md": "# Model\n",
      "packages/model/deep/GLOSSARY.md": "# Deep\n",
      "packages/ids/src/ids.contract.test.ts": "",
      "packages/ids/GLOSSARY.md": "# Ids\n",
      "packages/ids/web/src/ids.oracle.test.ts": "",
      "packages/ids/web/GLOSSARY.md": "# Web ids\n",
      "packages/kit/GLOSSARY.md": "# Kit\n",
    });
    expect(strays(checkContext(repo, policy(...workspaces)))).toEqual([
      "packages/ids/GLOSSARY.md",
      "packages/kit/GLOSSARY.md",
      "packages/model/deep/GLOSSARY.md",
    ]);
    const withSource = policy(...workspaces, {
      name: "@acme/tools",
      dir: "packages/tools",
      kind: "tooling",
      featuresFrom: kit.name,
    });
    expect(strays(checkContext(repo, withSource))).toEqual([
      "packages/ids/GLOSSARY.md",
      "packages/model/deep/GLOSSARY.md",
    ]);
  });

  const ORDERS = policy(
    { name: "@acme/orders", dir: "packages/orders", kind: "domain" },
    { name: "@acme/ledger", dir: "packages/ledger", kind: "vendor", db: "ledger" },
    { name: "@acme/stripe", dir: "packages/stripe", kind: "vendor" },
  );
  const DOMAINS = {
    ...BASE,
    "CONTEXT-MAP.md": "# Map\n- `packages/orders`\n- `packages/ledger`\n",
    "packages/orders/GLOSSARY.md": "# Orders\n",
    "packages/ledger/GLOSSARY.md": "# Ledger\n",
  };

  test("passes every canonical surface and skips generated directories", () => {
    const repo = makeRepo({
      ...DOMAINS,
      ...Record.fromEntries(
        Array.map(
          [
            "CLAUDE.md",
            "README.md",
            "CONTRIBUTING.md",
            "SECURITY.md",
            "CHANGELOG.md",
            "docs/adr/0001-refunds.md",
            ".github/pull_request_template.md",
            ".github/ISSUE_TEMPLATE/bug.md",
            "skills/deploy/SKILL.md",
            "templates/AGENTS.md",
            ".agents/skills/writing/SKILL.md",
            ".claude/skills/local/references/a.md",
            ".codex/skills/foo/SKILL.md",
            "node_modules/pkg/README.md",
            "packages/orders/node_modules/pkg/README.md",
            "packages/orders/dist/README.md",
            ".starship/cache/notes.md",
            ".turbo/a.md",
            "packages/web/.next/a.md",
          ],
          (file) => [file, "# Text\n"] as const,
        ),
      ),
    });
    expect(checkContext(repo, ORDERS).findings).toEqual([]);
  });

  test("rejects every other Markdown file and routes its facts to the glossary, the oracles, and the docs", () => {
    const stray = [
      "RULES.md",
      "SPEC.md",
      "notes/README.md",
      "packages/docs/guide.md",
      "packages/orders/CONTEXT.md",
      "packages/orders/README.MD",
      "packages/orders/src/GLOSSARY.md",
      "packages/stripe/GLOSSARY.md",
      "packages/stripe/README.md",
    ];
    const repo = makeRepo({
      ...DOMAINS,
      ...Record.fromEntries(Array.map(stray, (file) => [file, "# Text\n"] as const)),
    });
    const report = checkContext(repo, ORDERS);
    expect(strays(report)).toEqual(stray);
    expect(report.findings).toHaveLength(stray.length);
    for (const finding of report.findings) {
      expect(finding.level).toBe("fail");
      for (const part of [
        "Delete this file",
        "GLOSSARY.md",
        "*.oracle.test.ts",
        "oracles.lock",
        "CONTEXT-MAP.md or docs/",
      ]) {
        expect(finding.fix).toContain(part);
      }
    }
  });

  test("reads the files git lists: untracked files count, ignored and deleted ones do not", () => {
    const repo = makeRepo({
      ...BASE,
      ".gitignore": "scratch\n",
      "scratch/notes.md": "# Notes\n",
      "SPEC.md": "# Spec\n",
      "packages/orders/README.md": "# Orders\n",
    });
    for (const args of [
      ["init", "-q"],
      ["add", "SPEC.md"],
    ]) {
      expect(Bun.spawnSync(["git", ...args], { cwd: repo }).exitCode).toBe(0);
    }
    expect(strays(checkContext(repo, NONE))).toEqual(["SPEC.md", "packages/orders/README.md"]);
    rmSync(join(repo, "SPEC.md"));
    expect(strays(checkContext(repo, NONE))).toEqual(["packages/orders/README.md"]);
  });

  test("passes the repository directory that .agents/skills links to, and never one outside it", () => {
    const repo = makeRepo({
      ...BASE,
      "tools/ai/skills/writing/SKILL.md": "# Writing\n",
      "tools/ai/notes.md": "# Notes\n",
    });
    mkdirSync(join(repo, ".agents"));
    symlinkSync("../tools/ai/skills", join(repo, ".agents/skills"), "dir");
    expect(strays(checkContext(repo, NONE))).toEqual(["tools/ai/notes.md"]);

    mkdirSync(join(repo, ".claude"));
    symlinkSync("..", join(repo, ".claude/skills"), "dir");
    expect(strays(checkContext(repo, NONE))).toEqual(["tools/ai/notes.md"]);
  });

  test("allowMarkdown passes the files, directories, and globs it lists and nothing beside them", () => {
    const repo = makeRepo({
      ...BASE,
      "SPEC.md": "# Spec\n",
      ".changeset/odd-cats.md": "Fix.\n",
      "packages/a/CHANGELOG.md": "# Changes\n",
      "packages/a/README.md": "# A\n",
      "content/posts/one.md": "# One\n",
    });
    const allowMarkdown = ["SPEC.md", ".changeset/**", "packages/*/CHANGELOG.md", "content"];
    expect(strays(checkContext(repo, NONE, { allowMarkdown }))).toEqual(["packages/a/README.md"]);
  });

  test("a waiver downgrades the files its path matches to a warning that names the sunset", () => {
    const repo = makeRepo({
      ...BASE,
      "packages/a/README.md": "# A\n",
      "packages/a/SPEC.md": "# A\n",
    });
    const markdownWaivers = [{ path: "packages/*/README.md", sunset: "legacy-readmes" }];
    expect(checkContext(repo, NONE, { markdownWaivers }).findings).toMatchObject([
      { level: "warn", file: "packages/a/README.md", sunset: "legacy-readmes" },
      { level: "fail", file: "packages/a/SPEC.md" },
    ]);
  });
});

describe("starship/glossary-redefinition", () => {
  const MEMBERSHIP = policy({
    name: "@acme/membership",
    dir: "packages/membership",
    kind: "domain",
  });

  const redefined = (root: string, membership: string): ReadonlyArray<string> => {
    const repo = makeRepo({
      ...BASE,
      "CONTEXT-MAP.md": "# Map\n- `packages/membership`\n",
      "GLOSSARY.md": root,
      "packages/membership/GLOSSARY.md": membership,
    });
    const { findings } = checkContext(repo, MEMBERSHIP);
    expect(Array.map(findings, ({ rule }) => rule)).toEqual(
      Array.map(findings, () => "starship/glossary-redefinition"),
    );
    return Array.map(
      findings,
      ({ detail }) => Option.getOrUndefined(String.match(/"([^"]*)"/)(detail))?.[1] ?? detail,
    );
  };

  const FORMS = {
    "a level 2 heading": "# Glossary\n\n## Operator\n\nA member of support staff.\n",
    "a level 3 heading":
      "# Glossary\n\n## People\n\n### `Operator` ###\n\nA member of support staff.\n",
    "a dash bullet with a colon": "# Glossary\n\n- **Operator**: A member of support staff.\n",
    "a colon inside the bold": "# Glossary\n\n- **Operator:** A member of support staff.\n",
    "a star bullet with a dash": "# Glossary\n\n* **operator** - A member of support staff.\n",
    "an alias in parentheses": "# Glossary\n\n- **Operator** (`ops`): A member of support.\n",
    "a bold paragraph after another":
      "# Glossary\n\n**Seat**: A place.\n**Operator**: A member of support staff.\n",
    "a table row":
      "# Glossary\n\n| Term | Definition |\n| :--- | :--- |\n| Operator | A member of support. |\n",
    "a bold table row":
      "# Glossary\n\n| Name | Notes |\n| --- | --- |\n| **`Operator`** | A member of support. |\n",
    "a CRLF file": "# Glossary\r\n\r\n## Operator\r\n\r\nA member of support staff.\r\n",
  };

  test("finds a root term a package defines again, whichever form each file uses", () => {
    for (const [rootForm, root] of Record.toEntries(FORMS)) {
      for (const [form, membership] of Record.toEntries(FORMS)) {
        expect(
          Array.map(redefined(root, membership), String.toLowerCase),
          `${rootForm}, then ${form}`,
        ).toContain("operator");
      }
    }
  });

  test("names the file and the term, once, and says to use the root definition or rename", () => {
    const repo = makeRepo({
      ...BASE,
      "CONTEXT-MAP.md": "# Map\n- `packages/membership`\n",
      "GLOSSARY.md": "# Glossary\n\n- **Billing  account:** A payer.\n",
      "packages/membership/GLOSSARY.md":
        "# Membership\n\n- **Billing Account:** A seat.\n- **billing account:** A login.\n",
    });
    const { findings } = checkContext(repo, MEMBERSHIP);
    expect(findings).toMatchObject([
      {
        level: "fail",
        rule: "starship/glossary-redefinition",
        file: "packages/membership/GLOSSARY.md",
        detail: 'redefines "Billing Account", which the root GLOSSARY.md already defines',
      },
    ]);
    expect(findings[0]?.fix).toContain("as the root GLOSSARY.md defines it");
    expect(findings[0]?.fix).toContain("rename the entry");
  });

  test("reads no term from the ## Features section of either file, and reads the sections around it", () => {
    const root = "# Glossary\n\n## Bio verification\n\nA check of a bio.\n\n## Seat\n\nA place.\n";
    const features = [
      "## Features ##",
      "",
      "- **Seat:** An entry above the first feature.",
      "",
      "### Bio verification",
      "",
      "A member proves that they own an account.",
      "",
      "#### Seat",
      "",
      "A detail.",
      "",
      "",
    ];
    const text = Array.join(features, "\n");
    expect(redefined(root, `# Membership\n\n${text}`)).toEqual([]);
    expect(redefined(root, `# Membership\n\n${text}## Seat\n\nA chair.\n`)).toEqual(["Seat"]);
    expect(redefined(root, `# Membership\n\n### Seat\n\nA chair.\n\n${text}`)).toEqual(["Seat"]);
    expect(redefined(`# Glossary\n\n${text}`, "# Membership\n\n## Seat\n\nA chair.\n")).toEqual([]);
    expect(redefined(root, "# Membership\n\n## Terms\n\n### Features\n\nWhat it does.\n")).toEqual(
      [],
    );
  });

  test("checks a package GLOSSARY.md that allowMarkdown admits", () => {
    const repo = makeRepo({
      ...BASE,
      "GLOSSARY.md": FORMS["a level 2 heading"],
      "packages/ui/GLOSSARY.md": FORMS["a table row"],
    });
    const ui = policy({ name: "@acme/ui", dir: "packages/ui", kind: "ui" });
    expect(
      checkContext(repo, ui, { allowMarkdown: ["packages/ui/GLOSSARY.md"] }).findings,
    ).toMatchObject([{ rule: "starship/glossary-redefinition", file: "packages/ui/GLOSSARY.md" }]);
  });

  test("passes distinct terms, prose that uses a root term, shared section names, and entries that point to the root", () => {
    const root = Array.join(
      [
        "# Acme glossary",
        "",
        "## People",
        "",
        "The people Acme works with.",
        "",
        "- **Operator:** A member of support staff.",
        "",
        "## Scope",
        "",
        "Shared terms.",
        "",
        "## Things",
        "",
        "Nouns with a heading each.",
        "",
        "### Organization",
        "",
        "A workspace managed by one or more managers.",
        "",
        "**Note:** Keep this list short.",
        "",
      ],
      "\n",
    );
    const membership = Array.join(
      [
        "# Membership glossary",
        "",
        "## People",
        "",
        "Who asks and who answers.",
        "",
        "- **Membership Request:** A request that an Operator answers for an Organization.",
        "  **Operator**: is the root term, on a wrapped line.",
        "- **Operator** approvals close a Membership Request.",
        "- **Organization Manager:** A user who manages an **Organization**.",
        "- Operator: a plain list item.",
        "",
        "An answer comes from an",
        "**Operator** - never from the requester.",
        "",
        "## Scope",
        "",
        "Requests to join an Organization.",
        "",
        "## Things",
        "",
        "More nouns.",
        "",
        "### Verification Code",
        "",
        "A 7-day code.",
        "",
        "| State | Actor |",
        "| :--- | :--- |",
        "| Operator | decides |",
        "",
        "**Note:** An Operator never sees the code.",
        "",
        "```md",
        "- **Operator:** An example.",
        "```",
        "",
      ],
      "\n",
    );
    expect(redefined(root, membership)).toEqual([]);
    for (const pointer of [
      "- **Operator:** See the root GLOSSARY.md.\n",
      "- **Operator:** Defined in the root\n  [glossary](../../GLOSSARY.md#people).\n",
      "## Operator\n\nSee [Operator](../../GLOSSARY.md).\n",
    ]) {
      expect(redefined(root, `# Membership\n\n${pointer}`), pointer).toEqual([]);
    }
    expect(
      redefined(
        root,
        "# Membership\n\n- **Operator:** A bot. See the root [glossary](../../GLOSSARY.md).\n",
      ),
    ).toEqual(["Operator"]);
  });
});
