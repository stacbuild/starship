import { Array, Order, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Starship } from "../core/index.ts";
import type { DagReport } from "./index.ts";
import { checkDag, formatDag, mermaidLabel, summarizeDag } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-dag-format-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const SAMPLE = Starship.define({
  workspaces: {
    packages: {
      "@x/web": {
        kind: "ui",
        ui: { serverPaths: ["src/server.ts", "src/api"], allowServer: ["@x/obs"] },
      },
      "@x/kit": { kind: "ui", ui: { library: true } },
      "@x/model": { kind: "shared" },
      "@x/obs": { kind: "platform", platform: { serviceOnly: true } },
      "@x/ledger": { kind: "vendor" },
      "@x/testing": { kind: "tooling" },
    },
  },
  packs: [Starship.core()],
});

function sampleReport(): DagReport {
  return checkDag(
    makeRepo({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          workspaces: ["apps/*", "packages/*"],
        }),
      ),
      "apps/web/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@x/web",
          dependencies: {
            "@x/kit": "workspace:*",
            "@x/model": "workspace:*",
            "@x/obs": "workspace:*",
          },
          devDependencies: { "@x/testing": "workspace:*" },
        }),
      ),
      "apps/web/src/server.ts": "export {};\n",
      "apps/web/src/api/load.ts": "export {};\n",
      "packages/kit/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/kit" }),
      ),
      "packages/model/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/model" }),
      ),
      "packages/obs/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@x/obs",
          dependencies: { "@x/model": "workspace:*" },
        }),
      ),
      "packages/ledger/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/ledger" }),
      ),
      "packages/testing/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/testing" }),
      ),
      "packages/loose/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/loose" }),
      ),
    }),
    SAMPLE,
  );
}

describe("formatDag", () => {
  test("text groups workspaces by kind and lists only production edges with each target's traits", () => {
    expect(formatDag(sampleReport(), "text")).toBe(
      Array.join(
        [
          "Workspace DAG: 7 workspace(s), 4 production edge(s), acyclic",
          "",
          "ui",
          "  @x/kit (packages/kit; ui, ui.library)",
          '  @x/web (apps/web; ui, ui.serverPaths ["src/server.ts","src/api"])',
          "    -> @x/kit [ui, ui.library]",
          "    -> @x/model [shared]",
          "    -> @x/obs [platform, platform.serviceOnly]",
          "",
          "vendor",
          "  @x/ledger (packages/ledger; vendor)",
          "",
          "platform",
          "  @x/obs (packages/obs; platform, platform.serviceOnly)",
          "    -> @x/model [shared]",
          "",
          "shared",
          "  @x/model (packages/model; shared)",
          "",
          "tooling",
          "  @x/testing (packages/testing; tooling)",
          "",
          "undeclared",
          "  @x/loose (packages/loose; undeclared)",
          "",
        ],
        "\n",
      ),
    );
  });

  test("text appends each production cycle", () => {
    const report = checkDag(
      makeRepo({
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            workspaces: ["packages/*"],
          }),
        ),
        "packages/a/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@x/a",
            dependencies: { "@x/b": "workspace:*" },
          }),
        ),
        "packages/b/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@x/b",
            dependencies: { "@x/a": "workspace:*" },
          }),
        ),
      }),
      Starship.define({
        workspaces: { packages: {}, globs: { "packages/*": { kind: "tooling" } } },
        packs: [Starship.core()],
      }),
    );

    expect(summarizeDag(report)).toBe("2 workspace(s), 2 production edge(s), 1 cycle(s)");
    expect(String.split(String.trimEnd(formatDag(report, "text")), "\n").at(-1)).toBe(
      "cycle: @x/a -> @x/b -> @x/a",
    );
  });

  test("json round-trips the workspaces, edges, cycles, and findings, without the compiled policy", () => {
    const report = sampleReport();
    const parsed: unknown = Result.getOrThrow(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(formatDag(report, "json")),
    );

    const { policy, ...rest } = report;
    expect(policy).toBeDefined();
    expect(parsed).toEqual(structuredClone(rest));
    expect(report.edges).toContainEqual({
      from: "@x/web",
      to: "@x/testing",
      field: "devDependencies",
    });
    expect(Array.map(report.findings, (finding) => finding.file)).toEqual([
      "packages/loose/package.json",
    ]);
  });

  test("mermaid draws one uniquely named node per workspace inside its kind's subgraph and one arrow per production edge", () => {
    const lines = String.split(String.trimEnd(formatDag(sampleReport(), "mermaid")), "\n");
    expect(lines[0]).toBe("graph TD");

    const nodes = new Map<string, string>();
    const kindOf = new Map<string, string>();
    let kind = "";
    for (const line of lines.slice(1)) {
      const subgraph = /^ {2}subgraph kind_(\w+)\["(\w+)"\]$/.exec(line);
      const node = /^ {4}(\S+)\["(.+)"\]$/.exec(line);
      if (subgraph?.[1] !== undefined) {
        kind = subgraph[1];
      } else if (node?.[1] !== undefined && node[2] !== undefined) {
        nodes.set(node[2], node[1]);
        kindOf.set(node[2], kind);
      }
    }
    expect(Record.fromEntries(kindOf)).toEqual({
      "@x/model": "shared",
      "@x/obs": "platform",
      "@x/ledger": "vendor",
      "@x/web": "ui",
      "@x/kit": "ui",
      "@x/testing": "tooling",
      "@x/loose": "undeclared",
    });
    expect(new Set(nodes.values()).size).toBe(nodes.size);

    const id = (name: string): string => nodes.get(name) ?? name;
    expect(
      Array.sort(
        Array.filter(lines, (line) => String.includes("-->")(line)),
        Order.String,
      ),
    ).toEqual(
      Array.sort(
        [
          `  ${id("@x/obs")} --> ${id("@x/model")}`,
          `  ${id("@x/web")} --> ${id("@x/kit")}`,
          `  ${id("@x/web")} --> ${id("@x/model")}`,
          `  ${id("@x/web")} --> ${id("@x/obs")}`,
        ],
        Order.String,
      ),
    );
  });

  test("mermaid escapes quotes, entity markers, angle brackets, and control characters in labels", () => {
    expect(mermaidLabel('@x/"odd"#<pkg>\n\u0007')).toBe('"@x/#34;odd#34;#35;#60;pkg#62;#10;#7;"');

    const report: DagReport = {
      workspaces: [{ name: 'say "hi"', dir: "packages/hi", kind: "tooling" }],
      edges: [],
      cycles: [],
      cyclesTruncated: false,
      findings: [],
    };
    expect(formatDag(report, "mermaid")).toMatch(/^ {4}\S+\["say #34;hi#34;"\]$/m);
  });

  test("summary says the cycle count is a lower bound once enumeration stops at its limit", () => {
    const report: DagReport = {
      workspaces: [],
      edges: [],
      cycles: [["a", "b", "a"]],
      cyclesTruncated: true,
      findings: [],
    };
    expect(summarizeDag(report)).toBe("0 workspace(s), 0 production edge(s), more than 1 cycle(s)");
  });
});
