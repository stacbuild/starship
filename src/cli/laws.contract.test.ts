import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Result } from "effect";
import type { StarshipConfigInput } from "../core/index.ts";
import { parseLawsArgs, runCli } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const IMPORT = 'import { oracleProperty } from "@stacbuild/starship/oracle";';

const LONG =
  "For every paid order, a refund returns the paid amount at least once and never more than was paid, whatever the order of the refund requests that reach it, and every refund names the payment it reverses so the ledger balances to zero after the last one lands.";

const CONFIG: StarshipConfigInput = {
  workspaces: {
    packages: {
      "@acme/orders": { kind: "domain" },
      "@acme/stripe": { kind: "vendor" },
      "@acme/api": { kind: "service" },
      "@acme/kit": { kind: "tooling" },
    },
  },
  packs: [{ pack: "core" }, { pack: "oracle", lock: {} }],
};

function lawCall(id: string, owns: ReadonlyArray<string>, statement: string, limits?: string) {
  const law = limits === undefined ? { statement } : { statement, limits };
  return `oracleProperty({ id: ${JSON.stringify(id)}, owns: ${JSON.stringify(owns)}, law: ${JSON.stringify(law)} });`;
}

function repo(config: StarshipConfigInput = CONFIG, lock?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-laws-"));
  dirs.push(dir);
  const files = {
    "package.json": JSON.stringify({ name: "acme", workspaces: ["packages/*", "apps/*"] }),
    "starship.config.ts": `export default ${JSON.stringify(config)};\n`,
    "packages/orders/package.json": JSON.stringify({ name: "@acme/orders" }),
    "packages/stripe/package.json": JSON.stringify({ name: "@acme/stripe" }),
    "packages/kit/package.json": JSON.stringify({ name: "@acme/kit" }),
    "apps/api/package.json": JSON.stringify({ name: "@acme/api" }),
    "packages/orders/src/refunds.oracle.test.ts": [
      IMPORT,
      lawCall(
        "orders-refund-cap",
        ["src/refunds.ts#refund", "src/refunds.ts#cap"],
        LONG,
        "Partial refunds are outside the law.",
      ),
      lawCall("orders-ship-once", ["src/ship.ts"], "For every paid order, it ships once."),
      "",
    ].join("\n"),
    "packages/stripe/src/http/client.oracle.test.ts": [
      IMPORT,
      lawCall(
        "stripe-retry",
        ["src/http/client.ts#retry"],
        "For every failed call, the client retries twice.",
        "Network faults only.",
      ),
      "",
    ].join("\n"),
    "apps/api/src/routes.oracle.test.ts": [
      IMPORT,
      lawCall("api-routes", ["src/routes.ts#route"], "For every path, one route answers."),
      "",
    ].join("\n"),
    "packages/kit/src/kit.oracle.test.ts": [
      IMPORT,
      lawCall("kit-builds", [], "For every kit, it builds."),
      "",
    ].join("\n"),
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  if (lock !== undefined) {
    writeFileSync(join(dir, "oracles.lock"), lock);
  }
  return dir;
}

const LOCK = [
  "orders-refund-cap:",
  '  package: "@acme/orders"',
  `  statement: ${LONG.replace("at least", "at most")}`,
  "  limits: Partial refunds are outside the law.",
  "orders-old-rule:",
  '  package: "@acme/orders"',
  "  statement: For every order, the old rule held.",
  "stripe-retry:",
  '  package: "@acme/stripe"',
  "  statement: For every failed call, the client retries twice.",
  "api-routes:",
  '  package: "@acme/api"',
  "  statement: For every path, one route answers.",
  "kit-builds:",
  '  package: "@acme/kit"',
  "  statement: For every kit, it builds.",
  "",
].join("\n");

function laws(dir: string, ...args: ReadonlyArray<string>) {
  return runCli(["laws", ...args], dir);
}

describe("starship laws", () => {
  test("groups every law by layer, package, and oracle file, marks pending laws, and prints each statement in full", () => {
    const out = laws(repo(CONFIG, LOCK));
    expect(out.exitCode).toBe(0);
    expect(out.stderr).toBe("");
    const text = out.stdout;
    const lines = text.split("\n");
    expect(lines[0]).toBe(
      "STARSHIP LAWS  acme  (2 locked, 4 pending: 1 new, 2 changed, 1 removed)",
    );
    const order = [
      "DOMAIN",
      "  @acme/orders",
      "VENDOR",
      "  @acme/stripe",
      "SERVICE",
      "TOOLING",
    ].map((heading) => lines.indexOf(heading));
    expect(
      order.every((at, index) => at > 0 && (index === 0 || at > (order[index - 1] ?? 0))),
    ).toBe(true);
    expect(text).toContain("    refunds\n      • refund-cap  [2 owns]  [CHANGED]\n");
    expect(text).toContain(
      "      • ship-once  [1 owns]  [NEW]\n          For every paid order, it ships once.\n",
    );
    expect(text).toContain(
      "    (no longer in an oracle file)\n      • old-rule  [REMOVED]\n          For every order, the old rule held.\n",
    );
    expect(text).toContain(
      "          words:  the paid amount at [-most-] {+least+} once and never",
    );
    expect(text).toContain(
      "      • retry  [1 owns]  [CHANGED]\n          For every failed call, the client retries twice.\n          limits:\n          - (none)\n          + Network faults only.\n",
    );
    expect(text).toContain("      • routes  [1 owns]\n");
    expect(text).toContain("      • builds  [0 owns]\n");
    expect(text.replaceAll(/\n {12}(?=\S)/g, " ")).toContain(`          + ${LONG}\n`);
    expect(
      lines.filter((line) => line.startsWith("          ")).every((line) => line.length <= 96),
    ).toBe(true);
    expect(text).not.toContain("...");
    expect(text.trimEnd().split("\n").at(-1)).toBe(
      "Oracle laws differ from `oracles.lock`. Do not edit `oracles.lock` or run `bunx starship oracle lock` without explicit user approval. Show this diff to the user first.",
    );
  });

  test("keeps the line breaks of a statement and wraps each bullet under its own text, in full and in a diff", () => {
    const dir = repo(
      CONFIG,
      LOCK.replace(
        "For every order, the old rule held.",
        `|-\n    The old rule:\n\n    - ${"held for every order and ".repeat(5)}stopped.`,
      ),
    );
    const file = join(dir, "packages/stripe/src/http/client.oracle.test.ts");
    const bullet = `${"the client waits and ".repeat(5)}retries.`;
    writeFileSync(
      file,
      `${IMPORT}\n${lawCall("stripe-retry", ["src/http/client.ts#retry"], `A failed call:\n- ${bullet}\n- fails.`)}\n`,
    );
    const added = lawCall("stripe-calls", ["src/http/client.ts"], `Calls:\n\n- ${bullet}\n- end.`);
    writeFileSync(join(dir, "packages/stripe/src/calls.oracle.test.ts"), `${IMPORT}\n${added}\n`);

    const text = laws(dir, "--diff").stdout;
    expect(text).toContain(
      [
        "          The old rule:",
        "",
        "          - held for every order and held for every order and held for every order and held for",
        "            every order and held for every order and stopped.",
        "",
      ].join("\n"),
    );
    expect(text).toContain(
      [
        "      • calls  [1 owns]  [NEW]",
        "          Calls:",
        "",
        "          - the client waits and the client waits and the client waits and the client waits and",
        "            the client waits and retries.",
        "          - end.",
        "",
      ].join("\n"),
    );
    expect(text).toContain(
      [
        "          - For every failed call, the client retries twice.",
        "          + A failed call:",
        "            - the client waits and the client waits and the client waits and the client waits",
        "              and the client waits and retries.",
        "            - fails.",
        "",
      ].join("\n"),
    );
    expect(text.split("\n").every((line) => line === line.trimEnd())).toBe(true);
    expect(JSON.parse(laws(dir, "--json", "--package", "stripe").stdout)).toMatchObject({
      laws: [{ statement: `Calls:\n\n- ${bullet}\n- end.` }, {}],
    });
  });

  test("--diff --brief prints only pending laws, one line each, and --diff reports a clean lock in one line", () => {
    const dir = repo(CONFIG, LOCK);
    expect(laws(dir, "--diff", "--brief").stdout).toBe(
      [
        "STARSHIP LAWS  acme  (2 locked, 4 pending: 1 new, 2 changed, 1 removed)",
        "",
        "DOMAIN",
        "  @acme/orders",
        "    refunds",
        "      • refund-cap  [2 owns]  [CHANGED]",
        "      • ship-once  [1 owns]  [NEW]",
        "    (no longer in an oracle file)",
        "      • old-rule  [REMOVED]",
        "",
        "VENDOR",
        "  @acme/stripe",
        "    client",
        "      • retry  [1 owns]  [CHANGED]",
        "",
        "Oracle laws differ from `oracles.lock`. Do not edit `oracles.lock` or run `bunx starship oracle lock` without explicit user approval. Show this diff to the user first.",
        "",
      ].join("\n"),
    );
    expect(laws(dir, "--diff", "--package", "api,kit")).toEqual({
      exitCode: 0,
      stdout: "✓ oracles.lock: 2 law(s) locked, 0 pending\n",
      stderr: "",
    });
  });

  test("--full adds limits, owns entries, and file:line, and --package keeps the packages it names by full or short name", () => {
    const out = laws(repo(CONFIG, LOCK), "--full", "--package", "@acme/orders");
    expect(out.stdout).not.toContain("@acme/stripe");
    expect(out.stdout).toContain(
      "          limits: Partial refunds are outside the law.\n          owns:   src/refunds.ts#refund\n                  src/refunds.ts#cap\n          at:     packages/orders/src/refunds.oracle.test.ts:2\n",
    );
    expect(out.stdout).toContain(
      "          owns:   src/ship.ts\n          at:     packages/orders/src/refunds.oracle.test.ts:3\n",
    );
    expect(laws(repo(CONFIG, LOCK), "--brief", "--package=stripe").stdout).toContain(
      "      • retry  [1 owns]  [CHANGED]",
    );
  });

  test("--json prints the summary and every law's fields, keeping the before text of changed laws", () => {
    const out = laws(repo(CONFIG, LOCK), "--json", "--diff");
    const parsed: unknown = JSON.parse(out.stdout);
    expect(parsed).toMatchObject({
      repo: "acme",
      lockFile: "oracles.lock",
      summary: { total: 5, locked: 2, added: 1, changed: 2, removed: 1 },
    });
    expect(parsed).toMatchObject({
      laws: [
        {
          id: "orders-refund-cap",
          package: "@acme/orders",
          kind: "domain",
          group: "refunds",
          file: "packages/orders/src/refunds.oracle.test.ts",
          line: 2,
          status: "changed",
          statement: LONG,
          beforeStatement: LONG.replace("at least", "at most"),
          limits: "Partial refunds are outside the law.",
          owns: ["src/refunds.ts#refund", "src/refunds.ts#cap"],
        },
        { id: "orders-ship-once", status: "added", owns: ["src/ship.ts"] },
        {
          id: "orders-old-rule",
          status: "removed",
          group: null,
          file: null,
          line: null,
          owns: [],
        },
        { id: "stripe-retry", status: "changed", limits: "Network faults only.", beforeLimits: "" },
      ],
    });
  });

  test("with lock: false it lists laws as unlocked and refuses --diff", () => {
    const config: StarshipConfigInput = {
      ...CONFIG,
      packs: [{ pack: "core" }, { pack: "oracle", lock: false }],
    };
    const dir = repo(config);
    const out = laws(dir, "--brief", "--package", "orders");
    expect(out.stdout).toBe(
      [
        "STARSHIP LAWS  acme  (2 law(s), no lock file)",
        "",
        "DOMAIN",
        "  @acme/orders",
        "    refunds",
        "      • refund-cap  [2 owns]",
        "      • ship-once  [1 owns]",
        "",
      ].join("\n"),
    );
    const refused = laws(dir, "--diff");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("has no Starship.oracle() pack with a lock");
  });

  test("rejects unknown arguments, conflicting views, a missing package name, and a package no workspace matches", () => {
    expect(Result.isFailure(parseLawsArgs(["--brief", "--full"]))).toBe(true);
    expect(Result.isFailure(parseLawsArgs(["--json", "--full"]))).toBe(true);
    expect(Result.isFailure(parseLawsArgs(["--package"]))).toBe(true);
    expect(Result.isFailure(parseLawsArgs(["--package", "--diff"]))).toBe(true);
    expect(Result.isFailure(parseLawsArgs(["--wat"]))).toBe(true);
    expect(parseLawsArgs(["--package", "a, b", "--package=c", "--diff", "-h"])).toEqual(
      Result.succeed({
        help: true,
        diff: true,
        json: false,
        detail: "statement",
        packages: ["a", "b", "c"],
      }),
    );
    const dir = repo(CONFIG, LOCK);
    expect(laws(dir, "--help").stdout).toStartWith("Usage: starship laws");
    const unknown = laws(dir, "--package", "nope");
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toBe("starship laws: no workspace matches --package nope\n");
  });
});
