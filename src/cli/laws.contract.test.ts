import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Array, Option, Record, Result, Schema, String } from "effect";
import type { StarshipConfigInput } from "../core/index.ts";
import { parseLawsArgs, runCheck, runCli } from "./index.ts";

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
  return `oracleProperty({ id: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(id))}, owns: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(owns))}, law: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(law))} });`;
}

function repo(config: StarshipConfigInput = CONFIG, lock?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-laws-"));
  dirs.push(dir);
  const files = {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "acme",
        workspaces: ["packages/*", "apps/*"],
      }),
    ),
    "starship.config.ts": `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(config))};\n`,
    "packages/orders/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/orders" }),
    ),
    "packages/stripe/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/stripe" }),
    ),
    "packages/kit/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/kit" }),
    ),
    "apps/api/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/api" }),
    ),
    "packages/orders/src/refunds.oracle.test.ts": Array.join(
      [
        IMPORT,
        lawCall(
          "orders-refund-cap",
          ["src/refunds.ts#refund", "src/refunds.ts#cap"],
          LONG,
          "Partial refunds are outside the law.",
        ),
        lawCall("orders-ship-once", ["src/ship.ts"], "For every paid order, it ships once."),
        "",
      ],
      "\n",
    ),
    "packages/stripe/src/http/client.oracle.test.ts": Array.join(
      [
        IMPORT,
        lawCall(
          "stripe-retry",
          ["src/http/client.ts#retry"],
          "For every failed call, the client retries twice.",
          "Network faults only.",
        ),
        "",
      ],
      "\n",
    ),
    "apps/api/src/routes.oracle.test.ts": Array.join(
      [
        IMPORT,
        lawCall("api-routes", ["src/routes.ts#route"], "For every path, one route answers."),
        "",
      ],
      "\n",
    ),
    "packages/kit/src/kit.oracle.test.ts": Array.join(
      [IMPORT, lawCall("kit-builds", [], "For every kit, it builds."), ""],
      "\n",
    ),
  };
  for (const [file, content] of Record.toEntries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  if (lock !== undefined) {
    writeFileSync(join(dir, "oracles.lock"), lock);
  }
  return dir;
}

const LOCK = Array.join(
  [
    "orders-refund-cap:",
    '  package: "@acme/orders"',
    `  statement: ${String.replace("at least", "at most")(LONG)}`,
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
  ],
  "\n",
);

function laws(dir: string, ...args: ReadonlyArray<string>) {
  return runCli(["laws", ...args], dir);
}

describe("starship laws", () => {
  test("groups every law by layer, package, and oracle file, marks pending laws, and prints each statement in full", () => {
    const out = laws(repo(CONFIG, LOCK));
    expect(out.exitCode).toBe(0);
    expect(out.stderr).toBe("");
    const text = out.stdout;
    const lines = String.split(text, "\n");
    expect(lines[0]).toBe(
      "STARSHIP LAWS  acme  (2 locked, 4 pending: 1 new, 2 changed, 1 removed)",
    );
    const order = Array.map(
      ["DOMAIN", "  @acme/orders", "VENDOR", "  @acme/stripe", "SERVICE", "TOOLING"],
      (heading) => lines.indexOf(heading),
    );
    expect(
      Array.every(order, (at, index) => at > 0 && (index === 0 || at > (order[index - 1] ?? 0))),
    ).toBe(true);
    expect(text).toContain(
      Array.join(
        [
          "    refunds",
          "      orders-refund-cap  [CHANGED]  259/1600 chars (+1)",
          "      rules: 1 edited",
          "       1 edit  - For every paid order, a refund returns the paid amount at most once and never",
          `${String.repeat(75)(" ")}^^^^`,
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain(
      Array.join(
        [
          "      limits     unchanged (pass --full to print)",
          "      owns       src/refunds.ts#refund",
          "                 src/refunds.ts#cap",
          "      at         packages/orders/src/refunds.oracle.test.ts:2",
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain(
      Array.join(
        [
          "      orders-ship-once  [NEW]  36/1600 chars",
          "       1       + For every paid order, it ships once.",
          "      limits     none",
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain(
      Array.join(
        [
          "    (no longer in an oracle file)",
          "      orders-old-rule  [REMOVED]  35 chars",
          "               - For every order, the old rule held.",
          "      limits     none",
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain(
      Array.join(
        [
          "      stripe-retry  [CHANGED]  48/1600 chars",
          "      rules      unchanged (pass --full to print)",
          "      limits     1 new",
          "       1 new   + Network faults only.",
          "      owns       src/http/client.ts#retry",
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain("      • routes  [1 owns]\n");
    expect(text).toContain("      • builds  [0 owns]\n");
    expect(
      String.replaceAll(/\n +\^+/g, "")(String.replaceAll(/\n {17}(?=\w)/g, " ")(text)),
    ).toContain(String.slice(0, 90)(`               + ${LONG}`));
    expect(
      Array.every(
        Array.filter(lines, (line) => String.startsWith("      ")(line)),
        (line) => line.length <= 96,
      ),
    ).toBe(true);
    expect(text).not.toContain("...");
    expect(String.split(String.trimEnd(text), "\n").at(-1)).toBe(
      "Oracle laws differ from `oracles.lock`. Do not edit `oracles.lock` or run `bunx starship oracle lock` without explicit user approval. Show this diff to the user first.",
    );
  });

  test("keeps the line breaks of a statement and wraps each bullet under its own text, in full and in a diff", () => {
    const dir = repo(
      CONFIG,
      String.replace(
        "For every order, the old rule held.",
        `|-\n    The old rule:\n\n    - ${String.repeat(5)("held for every order and ")}stopped.`,
      )(LOCK),
    );
    const file = join(dir, "packages/stripe/src/http/client.oracle.test.ts");
    const bullet = `${String.repeat(5)("the client waits and ")}retries.`;
    writeFileSync(
      file,
      `${IMPORT}\n${lawCall("stripe-retry", ["src/http/client.ts#retry"], `A failed call:\n- ${bullet}\n- fails.`)}\n`,
    );
    const added = lawCall("stripe-calls", ["src/http/client.ts"], `Calls:\n\n- ${bullet}\n- end.`);
    writeFileSync(join(dir, "packages/stripe/src/calls.oracle.test.ts"), `${IMPORT}\n${added}\n`);

    const text = laws(dir, "--diff").stdout;
    expect(text).toContain(
      Array.join(
        [
          "               - The old rule:",
          "               - • held for every order and held for every order and held for every order and",
          "                   held for every order and held for every order and stopped.",
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain(
      Array.join(
        [
          "      stripe-calls  [NEW]  130/1600 chars",
          "       1       + Calls:",
          "       2       + • the client waits and the client waits and the client waits and the client",
          "                   waits and the client waits and retries.",
          "       3       + • end.",
          "",
        ],
        "\n",
      ),
    );
    expect(text).toContain(
      Array.join(
        [
          "      rules: 3 new, 1 gone",
          "         gone  - For every failed call, the client retries twice.",
          "       1 new   + A failed call:",
          "",
        ],
        "\n",
      ),
    );
    expect(Array.every(String.split(text, "\n"), (line) => line === String.trimEnd(line))).toBe(
      true,
    );
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
        laws(dir, "--json", "--package", "stripe").stdout,
      ).pipe(Result.getOrThrow),
    ).toMatchObject({
      laws: [{ statement: `Calls:\n\n- ${bullet}\n- end.` }, {}],
    });
  });

  test("--diff --brief prints only pending laws, one line each, and --diff reports a clean lock in one line", () => {
    const dir = repo(CONFIG, LOCK);
    expect(laws(dir, "--diff", "--brief").stdout).toBe(
      Array.join(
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
        ],
        "\n",
      ),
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
      "      limits     Partial refunds are outside the law.\n      owns       src/refunds.ts#refund\n                 src/refunds.ts#cap\n      at         packages/orders/src/refunds.oracle.test.ts:2\n",
    );
    expect(out.stdout).toContain(
      "      owns       src/ship.ts\n      at         packages/orders/src/refunds.oracle.test.ts:3\n",
    );
    expect(out.stdout).toContain(
      "--package hides 1 more pending law(s), which `bunx starship oracle lock` would lock too.\n",
    );
    expect(laws(repo(CONFIG, LOCK), "--full", "--package", "kit").stdout).toContain(
      "          owns:   (none)\n          at:     packages/kit/src/kit.oracle.test.ts:2\n",
    );
    expect(laws(repo(CONFIG, LOCK), "--diff", "--full").stdout).toContain(
      "       1         For every failed call, the client retries twice.\n      limits     1 new\n",
    );
    expect(laws(repo(CONFIG, LOCK), "--brief", "--package=stripe").stdout).toContain(
      "      • retry  [1 owns]  [CHANGED]",
    );
  });

  test("--json prints the summary and every law's fields, keeping the before text of changed laws", () => {
    const out = laws(repo(CONFIG, LOCK), "--json", "--diff");
    const parsed: unknown = Result.getOrThrow(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(out.stdout),
    );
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
          beforeStatement: String.replace("at least", "at most")(LONG),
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

  test("--color colors the same text the plain output prints, --no-color wins over a terminal, and marks replace color", () => {
    const dir = repo(CONFIG, LOCK);
    const plain = laws(dir, "--diff").stdout;
    const color = laws(dir, "--diff", "--color").stdout;
    expect(plain).not.toContain("\u001B");
    expect(color).toContain("\u001B[1;31mmost\u001B[0m");
    expect(color).toContain("\u001B[1;32mleast\u001B[0m");
    expect(color).toContain("\u001B[1morders-refund-cap\u001B[0m  \u001B[33;1m[CHANGED]\u001B[0m");
    const withoutMarks = Array.filter(
      String.split(plain, "\n"),
      (line) => !/^ +[\^~][\^~ ]*$|^\^ marks/.test(line),
    );
    const stripped: ReadonlyArray<string> = Array.map(
      String.split(Bun.stripANSI(color), "\n"),
      (line) => String.trimEnd(line),
    );
    expect(stripped).toEqual(withoutMarks);

    const terminal = { color: true };
    expect(runCli(["laws", "--diff"], dir, terminal).stdout).toBe(color);
    expect(runCli(["laws", "--diff", "--no-color"], dir, terminal).stdout).toBe(plain);
    expect(runCli(["laws", "--diff", "--json"], dir, terminal).stdout).not.toContain("\u001B");
  });

  test("--html prints one escaped page without scripts or remote files that holds every pending law", () => {
    const dir = repo(CONFIG, LOCK);
    writeFileSync(
      join(dir, "packages/kit/src/kit.oracle.test.ts"),
      `${IMPORT}\n${lawCall("kit-builds", [], "For every <kit> & part, it builds.")}\n`,
    );
    const out = runCli(["laws", "--diff", "--html"], dir, { color: true });
    expect(out.exitCode).toBe(0);
    const page = out.stdout;
    expect(page).toStartWith("<!doctype html>\n");
    expect(page).not.toMatch(/<script|<link|https?:/);
    expect(page).not.toContain("\u001B");
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("light-dark(");
    expect(page).toContain('<del class="loud">most</del>');
    expect(page).toContain('<ins class="loud">least</ins>');
    expect(page).toContain('id="orders-old-rule"');
    expect(page).toContain("&lt;");
    expect(page).toContain("&amp;");
    expect(page).not.toContain("<kit>");
    expect(page).toContain("Partial refunds are outside the law.");
    expect(page).toContain("packages/orders/src/refunds.oracle.test.ts:2");
    expect(page).toContain("src/refunds.ts#cap");
    expect(page).not.toContain('id="api-routes"');
    expect(page).toContain("Approve 5 pending law(s)");

    const some = laws(dir, "--diff", "--html", "--package", "stripe").stdout;
    expect(some).toContain("This page leaves out 4 more pending law(s)");
    expect(laws(dir, "--diff", "--html", "--package", "api").stdout).toContain(
      "No law differs from <code>oracles.lock</code>.",
    );
  });

  test("--out writes the page beside the caller, prints one line, and refuses the lock file", () => {
    const dir = repo(CONFIG, LOCK);
    const cwd = join(dir, "packages/orders");
    const out = runCli(["laws", "--diff", "--html", "--out", "review/laws.html"], cwd);
    const path = join(cwd, "review/laws.html");
    expect(out).toEqual({
      exitCode: 0,
      stdout: `✓ wrote the review page of 4 pending law(s) to ${path}\n`,
      stderr: "",
    });
    expect(readFileSync(path, "utf8")).toBe(laws(dir, "--diff", "--html").stdout);

    const refused = laws(dir, "--diff", "--html", "--out=oracles.lock");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("--out names the lock file");
    expect(readFileSync(join(dir, "oracles.lock"), "utf8")).toBe(LOCK);
    expect(laws(dir, "--diff", "--html", "--out", "package.json/x.html").stderr).toContain(
      "starship laws: cannot write ",
    );
  });

  test("with lock: false it lists laws as unlocked and refuses --diff", () => {
    const config: StarshipConfigInput = {
      ...CONFIG,
      packs: [{ pack: "core" }, { pack: "oracle", lock: false }],
    };
    const dir = repo(config);
    const out = laws(dir, "--brief", "--package", "orders");
    expect(out.stdout).toBe(
      Array.join(
        [
          "STARSHIP LAWS  acme  (2 law(s), no lock file)",
          "",
          "DOMAIN",
          "  @acme/orders",
          "    refunds",
          "      • refund-cap  [2 owns]",
          "      • ship-once  [1 owns]",
          "",
        ],
        "\n",
      ),
    );
    const refused = laws(dir, "--diff");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("has no Starship.oracle() pack with a lock");
  });

  test("rejects unknown arguments, conflicting views, a missing package name, and a package no workspace matches", () => {
    expect(parseLawsArgs(["--brief", "--full"]).pipe(Result.isFailure)).toBe(true);
    expect(parseLawsArgs(["--json", "--full"]).pipe(Result.isFailure)).toBe(true);
    expect(parseLawsArgs(["--package"]).pipe(Result.isFailure)).toBe(true);
    expect(parseLawsArgs(["--package", "--diff"]).pipe(Result.isFailure)).toBe(true);
    expect(parseLawsArgs(["--wat"]).pipe(Result.isFailure)).toBe(true);
    expect(parseLawsArgs(["--diff", "--html", "--full"])).toEqual(
      Result.fail("--html shows every field; drop --brief, --full, and --json"),
    );
    expect(parseLawsArgs(["--html"])).toEqual(
      Result.fail("--html shows the pending laws; pass it with --diff"),
    );
    expect(parseLawsArgs(["--diff", "--out", "x.html"])).toEqual(
      Result.fail("--out names the file of the --html page; pass it with --html"),
    );
    expect(parseLawsArgs(["--diff", "--html", "--out", "--full"])).toEqual(
      Result.fail("--out needs a file"),
    );
    expect(parseLawsArgs(["--color", "--no-color"])).toEqual(
      Result.fail("Pass at most one of --color or --no-color"),
    );
    expect(parseLawsArgs(["--package", "a, b", "--package=c", "--diff", "-h"])).toEqual(
      Result.succeed({
        help: true,
        diff: true,
        json: false,
        html: false,
        out: undefined,
        color: undefined,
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

function featureLaw(id: string, statement: string, feature?: string): string {
  const field = feature === undefined ? "" : `, feature: "${feature}"`;
  return `oracleProperty({ id: "${id}", law: { statement: "${statement}"${field} } });`;
}

describe("starship laws by feature", () => {
  const FILE = "packages/orders/src/refunds.oracle.test.ts";
  const GLOSSARY = Array.join(
    [
      "# Orders",
      "",
      "### Shipping",
      "",
      "Not a feature: it is outside the section.",
      "",
      "## Features",
      "",
      "Each feature of orders.",
      "",
      "### Refund & return",
      "",
      "A refund <returns> what a paid order",
      "cost.",
      "",
      "A second paragraph.",
      "",
      "```md",
      "### Fenced",
      "",
      "Not a feature.",
      "```",
      "",
      "## Terms",
      "",
      "### Shipping",
      "",
      "Not a feature either.",
      "",
    ],
    "\n",
  );
  const FEATURE_LOCK = Array.join(
    [
      "orders-cap:",
      '  package: "@acme/orders"',
      "  feature: shipping",
      "  statement: A refund has a cap.",
      "orders-once:",
      '  package: "@acme/orders"',
      "  feature: refund-return",
      "  statement: A refund pays once.",
      "orders-gone:",
      '  package: "@acme/orders"',
      "  feature: refund-return",
      "  statement: A refund is gone.",
      "orders-old:",
      '  package: "@acme/orders"',
      "  statement: An old rule.",
      "",
    ],
    "\n",
  );

  function featureRepo(glossary = GLOSSARY): string {
    const dir = repo(CONFIG, FEATURE_LOCK);
    writeFileSync(join(dir, "packages/orders/GLOSSARY.md"), glossary);
    writeFileSync(
      join(dir, FILE),
      Array.join(
        [
          IMPORT,
          featureLaw("orders-plain", "A plain rule."),
          featureLaw("orders-ship", "An order ships.", "shipping"),
          featureLaw("orders-once", "A refund pays once.", "refund-return"),
          featureLaw("orders-cap", "A refund has a cap.", "refund-return"),
          "",
        ],
        "\n",
      ),
    );
    return dir;
  }

  test("groups a package with features by feature, with the glossary name, law count, and summary above its laws", () => {
    const dir = featureRepo();
    expect(laws(dir, "--brief", "--package", "orders,stripe").stdout).toStartWith(
      Array.join(
        [
          "STARSHIP LAWS  acme  (1 locked, 6 pending: 3 new, 1 changed, 2 removed)",
          "",
          "DOMAIN",
          "  @acme/orders",
          "    Refund & return (refund-return, 3 laws)",
          "      A refund <returns> what a paid order cost.",
          "      • once  [0 owns]",
          "      • cap  [0 owns]  [CHANGED]",
          "      • gone  [REMOVED]",
          "    shipping (1 law)",
          "      • ship  [0 owns]  [NEW]",
          "    (unassigned)",
          "      • plain  [0 owns]  [NEW]",
          "    (no longer in an oracle file)",
          "      • old  [REMOVED]",
          "",
          "VENDOR",
          "  @acme/stripe",
          "    client",
          "      • retry  [1 owns]  [NEW]",
          "",
        ],
        "\n",
      ),
    );
    writeFileSync(
      join(dir, "packages/orders/GLOSSARY.md"),
      String.replaceAll("\n", "\r\n")(GLOSSARY),
    );
    expect(laws(dir).stdout).toContain(
      "    Refund & return (refund-return, 3 laws)\n      A refund <returns> what a paid order cost.\n      • once",
    );
    rmSync(join(dir, "packages/orders/GLOSSARY.md"));
    expect(laws(dir, "--brief").stdout).toContain("    refund-return (3 laws)\n      • once");
  });

  test("--diff counts the pending laws of each feature and prints a feature move beside an unchanged statement", () => {
    const dir = featureRepo();
    const text = laws(dir, "--diff").stdout;
    expect(text).toContain(
      Array.join(
        [
          "    Refund & return (refund-return, 2 laws)",
          "      A refund <returns> what a paid order cost.",
          "      orders-cap  [CHANGED]  19/1600 chars",
          "      rules      unchanged (pass --full to print)",
          "      feature    shipping -> refund-return",
          "      limits     none",
          "",
        ],
        "\n",
      ),
    );
    expect(text).not.toContain("orders-once");
    expect(Bun.stripANSI(laws(dir, "--diff", "--color").stdout)).toContain(
      "      A refund <returns> what a paid order cost.\n",
    );
  });

  test("--json gives each law its feature, the glossary name and summary, and the feature it moved from", () => {
    const parsed: unknown = Result.getOrThrow(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
        laws(featureRepo(), "--json", "--package", "orders").stdout,
      ),
    );
    const info = {
      feature: "refund-return",
      featureName: "Refund & return",
      featureSummary: "A refund <returns> what a paid order cost.",
    };
    expect(parsed).toMatchObject({
      laws: [
        { id: "orders-once", group: "refunds", ...info },
        { id: "orders-cap", status: "changed", beforeFeature: "shipping", ...info },
        { id: "orders-gone", status: "removed", ...info },
        { id: "orders-ship", feature: "shipping" },
        { id: "orders-plain", feature: null },
        { id: "orders-old", feature: null },
      ],
    });
    expect(parsed).not.toHaveProperty("laws.0.beforeFeature");
    expect(parsed).not.toHaveProperty("laws.3.featureName");
  });

  test("--html puts an escaped feature header above its law cards and a badge on a law that moved", () => {
    const dir = featureRepo();
    const page = laws(dir, "--diff", "--html").stdout;
    const parts = [
      '<h2 class="group">DOMAIN · @acme/orders</h2>',
      '<h3>Refund &amp; return <code class="slug">refund-return</code> <span class="dim">2 laws</span></h3><p>A refund &lt;returns&gt; what a paid order cost.</p>',
      'id="orders-cap"',
      '<span class="feature-move">feature: shipping -&gt; refund-return</span>',
      'id="orders-gone"',
      '<h3>shipping <span class="dim">1 law</span></h3></div>',
      'id="orders-ship"',
      "<h3>(unassigned)</h3>",
      'id="orders-plain"',
      "<h3>(no longer in an oracle file)</h3>",
      'id="orders-old"',
      '<h2 class="group">VENDOR · @acme/stripe</h2>\n<details class="law"',
    ];
    const at = Array.map(parts, (part) => Option.getOrElse(String.indexOf(part)(page), () => -1));
    expect(Array.every(at, (index) => index > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(page).toContain('<span class="dim">feature changed</span>');
    expect(laws(repo(CONFIG, LOCK), "--diff", "--html").stdout).not.toContain('class="feature"');
  });

  test("shows a shared package the features of the workspace its featuresFrom names, by the slugs that lint accepts", () => {
    const dir = repo(
      {
        ...CONFIG,
        workspaces: {
          packages: {
            ...CONFIG.workspaces.packages,
            "@acme/order-ids": { kind: "shared", featuresFrom: "@acme/orders" },
          },
        },
      },
      "",
    );
    const files = {
      "packages/orders/GLOSSARY.md":
        "# Orders\n\n## Features\n\n### Buyer's café\n\nA buyer picks up an order at the café.\n\n### Bare\n",
      "packages/order-ids/package.json": '{ "name": "@acme/order-ids" }',
      "packages/order-ids/GLOSSARY.md":
        "# Order ids\n\n## Features\n\n### Buyers cafe\n\nNever read.\n",
      "packages/order-ids/src/ids.oracle.test.ts": Array.join(
        [
          IMPORT,
          featureLaw("buyers-cafe.pickup-code", "A pickup code is unique.", "buyers-cafe"),
          featureLaw("bare.code", "A code has six digits.", "bare"),
          "",
        ],
        "\n",
      ),
    };
    for (const [file, content] of Record.toEntries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    const summary = "A buyer picks up an order at the café.";
    const heading = `    Buyer's café (buyers-cafe, 1 law)\n      ${summary}\n`;
    for (const args of [[], ["--diff"], ["--brief"]]) {
      expect(laws(dir, ...args, "--package", "order-ids").stdout).toContain(heading);
    }
    expect(laws(dir, "--brief", "--package", "order-ids").stdout).toContain(
      "SHARED\n  @acme/order-ids\n    Bare (bare, 1 law)\n      • bare.code",
    );
    const json = laws(dir, "--json", "--package", "order-ids").stdout;
    expect(json).toContain('"featureName": "Buyer\'s café"');
    expect(json).toContain(`"featureSummary": "${summary}"`);
    const page = laws(dir, "--diff", "--html").stdout;
    expect(page).toContain('<h2 class="group">SHARED · @acme/order-ids</h2>');
    expect(page).toContain(
      `café <code class="slug">buyers-cafe</code> <span class="dim">1 law</span></h3><p>${summary}</p>`,
    );
    expect(page).not.toContain("Never read.");
  });

  test("keeps the oracle file groups of a package whose laws have no feature, also when its glossary lists features", () => {
    const dir = repo(CONFIG, LOCK);
    const views = [["--brief"], ["--diff"], ["--json"], ["--diff", "--html"]];
    const before = Array.map(views, (args) => laws(dir, ...args).stdout);
    writeFileSync(join(dir, "packages/orders/GLOSSARY.md"), GLOSSARY);
    expect(Array.map(views, (args) => laws(dir, ...args).stdout)).toEqual(before);
    expect(before[0]).toContain("  @acme/orders\n    refunds\n      • refund-cap");
  });
});

const checkLock = (dir: string) => runCheck(dir, { steps: ["lock"], checkSkills: false });

describe("oracle body drift", () => {
  const FILE = "packages/kit/src/kit.oracle.test.ts";
  const ID = "kit-builds";
  const oracle = (back: number, statement = "For every kit, it builds."): string =>
    Array.join(
      [
        IMPORT,
        `const EXAMPLES = [{ paid: 10, back: ${back} }];`,
        `oracleProperty({ id: "${ID}", law: { statement: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(statement))} }, examples: EXAMPLES });`,
        "",
      ],
      "\n",
    );
  const CHANGED = "changed since the lock, without a law-text diff";

  function locked(): string {
    const dir = repo({
      ...CONFIG,
      packs: [
        { pack: "core" },
        { pack: "oracle", lock: {}, strict: [{ packages: ["@acme/kit"], exclude: ["src/io"] }] },
      ],
    });
    writeFileSync(join(dir, FILE), oracle(10));
    expect(runCli(["oracle", "lock"], dir).exitCode).toBe(0);
    return dir;
  }

  test("laws --diff, its page, and the lock step name the law and its place, and exit 0", () => {
    const dir = locked();
    writeFileSync(join(dir, FILE), oracle(12));

    const text = laws(dir, "--diff");
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toStartWith("✓ oracles.lock: 5 law(s) locked, 0 pending\n\n! 1 law(s)");
    expect(text.stdout).toContain(CHANGED);
    expect(text.stdout).toContain(`    ${ID}  ${FILE}:3\n`);

    const page = laws(dir, "--diff", "--html");
    expect(page.exitCode).toBe(0);
    expect(page.stdout).toContain('<section class="approve" id="body-drift">');
    expect(page.stdout).toContain(CHANGED);
    expect(page.stdout).toContain(`<b>${ID}</b> <code>${FILE}:3</code>`);
    expect(laws(dir, "--diff", "--html", "--out", "review.html").stdout).toContain(
      "0 pending law(s) and 1 oracle body change(s) without a law-text diff to ",
    );

    const json = laws(dir, "--diff", "--json").stdout;
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(json).pipe(Result.getOrThrow),
    ).toMatchObject({
      laws: [],
      bodyDrift: [{ id: ID, package: "@acme/kit", file: FILE, line: 3 }],
    });

    const step = checkLock(dir);
    expect(step.exitCode).toBe(0);
    expect(step.stdout).toContain("✓ oracles.lock: 5 law(s) locked\n");
    expect(step.stdout).toContain(`! lock [${FILE}:3]: law ${ID}: `);
    expect(step.stdout).toContain(CHANGED);
  });

  test("still names a changed body when the law only gains a feature", () => {
    const dir = locked();
    writeFileSync(
      join(dir, FILE),
      String.replace("law: { ", 'law: { feature: "kits", ')(oracle(12)),
    );
    const text = laws(dir, "--diff").stdout;
    expect(text).toContain("      feature    (unassigned) -> kits\n");
    expect(text).toContain(CHANGED);
    expect(text).toContain(`    ${ID}  ${FILE}:3\n`);
  });

  test("says nothing for an unchanged body, a lock without hashes, or a law whose text changed", () => {
    const dir = locked();
    const lock = readFileSync(join(dir, "oracles.lock"), "utf8");
    const silent = () => {
      for (const { stdout } of [
        laws(dir, "--diff"),
        laws(dir, "--diff", "--html"),
        checkLock(dir),
      ]) {
        expect(stdout).not.toContain(CHANGED);
      }
    };
    writeFileSync(
      join(dir, FILE),
      String.replace("[{ paid: 10,", "[\n  // why\n  { paid: 10,")(oracle(10)),
    );
    silent();

    writeFileSync(join(dir, FILE), oracle(12, "For every kit, it builds twice."));
    silent();
    expect(checkLock(dir).exitCode).toBe(1);

    writeFileSync(join(dir, FILE), oracle(12));
    writeFileSync(join(dir, "oracles.lock"), String.replaceAll(/ {2}bodyHash: .*\n/g, "")(lock));
    silent();
    expect(checkLock(dir).exitCode).toBe(0);
  });
});
