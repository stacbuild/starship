import { Array, Record, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPapercuts, papercutsJsonSchema, triagePapercuts } from "./index.ts";

const SCHEMA_FILE = resolve(import.meta.dir, "../../schemas/papercuts.schema.json");
const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-papercut-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("@stacbuild/starship/papercut", () => {
  test("committed papercuts.schema.json matches papercutsJsonSchema() byte-for-byte", () => {
    const expected = `${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(papercutsJsonSchema()))}\n`;
    const actual = readFileSync(SCHEMA_FILE, "utf8");
    expect(actual).toBe(expected);
  });

  test("accepts explicit empty array, rejects truncated empty file, and accepts fresh valid entries", () => {
    const emptyRepo = makeRepo({ "papercuts.yaml": "[]\n" });
    expect(checkPapercuts(emptyRepo, { today: "2026-06-01" }).findings).toEqual([]);

    const truncatedRepo = makeRepo({ "papercuts.yaml": "" });
    expect(checkPapercuts(truncatedRepo, { today: "2026-06-01" }).findings[0]?.kind).toBe("schema");

    const badToday = checkPapercuts(emptyRepo, { today: "2026-02-30" });
    expect(badToday.findings[0]?.kind).toBe("schema");

    const repo = makeRepo({
      "papercuts.yaml": Array.join(
        [
          "- id: unclear-db-helper",
          '  date: "2026-05-20"',
          "  area: db",
          "  where: platform/db/src/client.ts",
          "  hit: Helper threw an opaque error when called without a transaction.",
          "  suggested_fix: Require a typed connection service parameter.",
        ],
        "\n",
      ),
    });

    const report = checkPapercuts(repo, { today: "2026-06-01" });
    expect(report.count).toBe(1);
    expect(report.findings).toEqual([]);
  });

  test("reads the ledger a custom file names and reports it by that path when missing", () => {
    const repo = makeRepo({
      "papercuts.yaml": "not: [valid\n",
      "ops/papercuts.yaml": Array.join(
        [
          "- id: unclear-db-helper",
          '  date: "2026-05-20"',
          "  area: db",
          "  where: platform/db/src/client.ts",
          "  hit: Helper threw an opaque error when called without a transaction.",
          "  suggested_fix: Require a typed connection service parameter.",
        ],
        "\n",
      ),
    });

    const report = checkPapercuts(repo, { today: "2026-06-01", file: "ops/papercuts.yaml" });
    expect(report.findings).toEqual([]);
    expect(Array.map(report.entries, (entry) => entry.id)).toEqual(["unclear-db-helper"]);
    expect(checkPapercuts(repo, { today: "2026-06-01" }).findings[0]?.id).toBe("papercuts.yaml");
    expect(
      checkPapercuts(repo, { today: "2026-06-01", file: "ops/missing.yaml" }).findings,
    ).toEqual([
      {
        level: "fail",
        kind: "schema",
        id: "ops/missing.yaml",
        detail: "missing",
        fix: "Create `ops/missing.yaml` (write `[]` explicitly when no papercuts exist); `starship init` scaffolds the default `papercuts.yaml`.",
      },
    ]);
  });

  test("fails on invalid area, excess properties, duplicate IDs, and impossible dates", () => {
    const invalidArea = makeRepo({
      "papercuts.yaml": Array.join(
        [
          "- id: bad-area",
          '  date: "2026-05-20"',
          "  area: unknown-area",
          "  where: src/a.ts",
          "  hit: Friction.",
          "  suggested_fix: Fix it.",
        ],
        "\n",
      ),
    });
    expect(checkPapercuts(invalidArea, { today: "2026-06-01" }).findings[0]?.level).toBe("fail");

    const dupAndBadDate = makeRepo({
      "papercuts.yaml": Array.join(
        [
          "- id: same-id",
          '  date: "2026-02-30"',
          "  area: ci",
          "  where: ci.yml",
          "  hit: First.",
          "  suggested_fix: Fix.",
          "- id: same-id",
          '  date: "2026-05-20"',
          "  area: ci",
          "  where: ci.yml",
          "  hit: Second.",
          "  suggested_fix: Fix.",
        ],
        "\n",
      ),
    });
    const report = checkPapercuts(dupAndBadDate, { today: "2026-06-01" });
    expect(
      Array.map(report.findings, (finding) => [finding.id, finding.level, finding.kind]),
    ).toEqual([
      ["same-id", "fail", "schema"],
      ["same-id", "fail", "schema"],
    ]);
  });

  test("warns (never fails) when an open papercut exceeds staleDays", () => {
    const repo = makeRepo({
      "papercuts.yaml": Array.join(
        [
          "- id: old-friction",
          '  date: "2026-04-01"',
          "  area: tooling",
          "  where: scripts/dev.ts",
          "  hit: Script fails silently when port is busy.",
          "  suggested_fix: Print the conflicting PID and exit 1.",
        ],
        "\n",
      ),
    });

    const report = checkPapercuts(repo, { today: "2026-06-01", staleDays: 30 });
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      level: "warn",
      kind: "stale",
      id: "old-friction",
    });
  });

  test("triagePapercuts groups by area ordered by count desc then area asc", () => {
    const repo = makeRepo({
      "papercuts.yaml": Array.join(
        [
          "- id: doc-1",
          '  date: "2026-05-10"',
          "  area: docs",
          "  where: README.md",
          "  hit: Outdated command.",
          "  suggested_fix: Update README.",
          "- id: ci-2",
          '  date: "2026-05-15"',
          "  area: ci",
          "  where: turbo.json",
          "  hit: Cache miss.",
          "  suggested_fix: Pin inputs.",
          "- id: ci-1",
          '  date: "2026-05-05"',
          "  area: ci",
          "  where: pr.yml",
          "  hit: Slow step.",
          "  suggested_fix: Cache step.",
        ],
        "\n",
      ),
    });

    const report = checkPapercuts(repo, { today: "2026-06-01" });
    const groups = triagePapercuts(report.entries);
    expect(
      Array.map(groups, (group) => [group.area, Array.map(group.entries, (entry) => entry.id)]),
    ).toEqual([
      ["ci", ["ci-1", "ci-2"]],
      ["docs", ["doc-1"]],
    ]);
  });
});
