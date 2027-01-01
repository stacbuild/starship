import { Array, Record } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { StarshipConfigInput } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import { toOxlintConfig } from "./config.ts";
import {
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  scratchProject,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";

const BOUNDARY = "starship(contract-boundary)";
const PLACEMENT = "oracle(require-oracle-tests)";
const DOM = "starship(no-dom-render-tests)";

const WEB = "apps/web";
const KIT = "packages/kit";

afterAll(removeProjects);

const linted = lintTogether();

const ORACLE_PLUGIN = {
  name: "oracle",
  specifier: fileURLToPath(import.meta.resolve("@stacbuild/starship/oracle/plugin")),
};

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@example/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: [] } },
  "@example/kit": { kind: "ui", ui: { library: true } },
  "@example/shared": { kind: "shared" },
  "@example/db": { kind: "platform" },
};

const configOf = (thinShell: Parameters<typeof Starship.thinShell>[0]) =>
  starshipConfig(
    {
      workspaces: { packages: PACKAGES },
      packs: [
        Starship.core(),
        Starship.database({ package: "@example/db" }),
        Starship.oracle(),
        Starship.thinShell(thinShell),
      ],
    },
    { jsPlugins: [ORACLE_PLUGIN] },
  );

const BASE = {
  "package.json": ROOT("packages/*", "apps/*"),
  "tsconfig.json": TSCONFIG,
  [`${WEB}/package.json`]: pkg("@example/web", {
    exports: { "./format": "./src/format.ts", "./auth": "./src/server/auth.ts" },
    imports: { "#format": "./src/format.ts", "#auth": "./src/server/auth.ts" },
  }),
  [`${WEB}/tsconfig.json`]: '{"compilerOptions":{"paths":{"~/*":["./src/*"]}}}',
  [`${KIT}/package.json`]: pkg("@example/kit", { exports: { ".": "./src/tokens.ts" } }),
  "packages/shared/package.json": pkg("@example/shared", { exports: { ".": "./src/index.ts" } }),
  "packages/shared/src/index.ts": "export const currency = 'EUR';\n",
  "packages/db/package.json": pkg("@example/db"),
};

const within = (
  dir: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([file, text]) => [`${dir}/${file}`, text]),
  );

const hits = (dir: string, files: ReadonlyArray<string>): Readonly<Record<string, number>> =>
  Record.fromEntries(Array.map(files, (file) => [`${dir}/${file}`, 1]));

const uses = (specifier: string, name = "value"): string =>
  `export { ${name} } from "${specifier}";\n`;

const VALUE = "export const value = 1;\n";

const KIT_FILES = {
  "src/tokens.ts": VALUE,
  "src/tokens.testkit.ts": uses("./tokens.ts"),
  "src/direct.contract.test.ts": uses("./tokens.ts"),
  "src/hop.contract.test.ts": uses("./tokens.testkit.ts"),
  "src/self.contract.test.ts": uses("@example/kit"),
};

const WEB_FILES = {
  "src/format.ts": VALUE,
  "src/format.testkit.ts": uses("./format.ts"),
  "src/server/auth.ts": VALUE,
  "src/server.testkit.ts": uses("./server/auth.ts"),
  "src/db.testkit.ts": lines('import { eq } from "drizzle-orm";', "export const value = eq;"),
};

const BROWSER_PASSES = {
  "src/format.contract.test.ts": uses("./format.ts"),
  "src/hop.contract.test.ts": uses("./format.testkit.ts"),
  "src/alias.contract.test.ts": uses("~/format.ts"),
  "src/subpath.contract.test.ts": uses("#format"),
  "src/self.contract.test.ts": uses("@example/web/format"),
  "src/lazy.contract.test.ts": 'export const value = import("./format.ts");\n',
  "src/typed-server.contract.test.ts": lines(
    'import type { value as Auth } from "./server/auth.ts";',
    'import { value } from "./format.ts";',
    "export const checked = (auth: typeof Auth) => [auth, value];",
  ),
  "src/http.contract.test.ts": lines(
    'import { value } from "./format.ts";',
    'export const checked = [value, fetch("http://localhost")];',
  ),
};

const SERVER_BYPASSES = {
  "src/auth.contract.test.ts": uses("./server/auth.ts"),
  "src/auth-hop.contract.test.ts": uses("./server.testkit.ts"),
  "src/auth-alias.contract.test.ts": uses("~/server/auth.ts"),
  "src/auth-subpath.contract.test.ts": uses("#auth"),
  "src/auth-self.contract.test.ts": uses("@example/web/auth"),
  "src/auth-beside.contract.test.ts": lines(
    'import { value as format } from "./format.ts";',
    'import { value as auth } from "./server/auth.ts";',
    "export const checked = [format, auth];",
  ),
  "src/auth-files.contract.test.ts": lines(
    'import { readFileSync } from "node:fs";',
    'import { value } from "./server/auth.ts";',
    "export const checked = [readFileSync, value];",
  ),
};

const DATABASE_TESTS = {
  "src/db.contract.test.ts": lines(
    'import { eq } from "drizzle-orm";',
    'import { value } from "./format.ts";',
    "export const checked = [eq, value];",
  ),
  "src/db-hop.contract.test.ts": lines(
    'import { value as db } from "./db.testkit.ts";',
    'import { value } from "./format.ts";',
    "export const checked = [db, value];",
  ),
  "src/db-package.contract.test.ts": lines(
    'import { db } from "@example/db";',
    'import { value } from "./format.ts";',
    "export const checked = [db, value];",
  ),
  "src/harness.contract.test.ts": lines(
    'import { database } from "@stacbuild/starship/testing/postgres";',
    'import { value } from "./format.ts";',
    "export const checked = [database, value];",
  ),
};

const UNLOADED_TESTS = {
  "src/foreign.contract.test.ts": uses("@example/shared", "currency"),
  "src/empty.contract.test.ts": "export const checked = 1 + 1;\n",
  "src/files.contract.test.ts": uses("node:fs", "readFileSync"),
  "src/typed.contract.test.ts": 'export type { value } from "./format.ts";\n',
};

describe("contract tests of a ui workspace without the browser pure-module ban", () => {
  test(
    "a ui library checks its tokens directly, through a testkit, and through its own exports, and refuses oracle and generic tests",
    linted(
      {
        config: configOf({}),
        files: {
          ...BASE,
          ...within(KIT, {
            ...KIT_FILES,
            "src/tokens.oracle.test.ts": uses("./tokens.ts"),
            "src/tokens.test.ts": uses("./tokens.ts"),
            "src/foreign.contract.test.ts": uses("@example/shared", "currency"),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BOUNDARY)).toEqual(hits(KIT, ["src/foreign.contract.test.ts"]));
        expect(hitsFrom(diags, PLACEMENT)).toEqual(
          hits(KIT, ["src/tokens.oracle.test.ts", "src/tokens.test.ts"]),
        );
        expect(messageOf(diags, PLACEMENT, `${KIT}/src/tokens.test.ts`)).toContain(
          "rename it to <name>.contract.test.<ext>, or move pure business logic into a package that owns oracle tests",
        );
      },
    ),
  );

  test(
    "a browser contract test of a ui app loads a browser file of that app by any import path, no server file, and no database",
    linted(
      {
        config: configOf({}),
        files: {
          ...BASE,
          ...within(WEB, {
            ...WEB_FILES,
            ...BROWSER_PASSES,
            ...SERVER_BYPASSES,
            ...DATABASE_TESTS,
            ...UNLOADED_TESTS,
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, PLACEMENT)).toEqual({});
        expect(hitsFrom(diags, BOUNDARY)).toEqual(
          hits(WEB, [
            ...Record.keys(SERVER_BYPASSES),
            ...Record.keys(DATABASE_TESTS),
            ...Record.keys(UNLOADED_TESTS),
          ]),
        );
        for (const file of Record.keys(SERVER_BYPASSES)) {
          const message = messageOf(diags, BOUNDARY, `${WEB}/${file}`);
          expect(message, file).toContain("loads the server file src/server/auth.ts");
          expect(message, file).toContain("under ui.serverPaths");
        }
        expect(messageOf(diags, BOUNDARY, `${WEB}/src/db.contract.test.ts`)).toContain(
          'is a browser contract test in @example/web (ui), but reaches the database ("drizzle-orm"); a browser ui contract test checks browser modules, not the database.',
        );
        for (const file of Record.keys(UNLOADED_TESTS)) {
          expect(messageOf(diags, BOUNDARY, `${WEB}/${file}`), file).toContain(
            "neither it nor a testkit it imports loads a browser production file of @example/web",
          );
        }
      },
    ),
  );

  test(
    "server contract tests keep their real boundary, and oracle, generic, and DOM render tests stay refused",
    linted(
      {
        config: configOf({ checkUiBrowserPureModules: false }),
        files: {
          ...BASE,
          ...within(WEB, {
            ...WEB_FILES,
            "src/server/auth.contract.test.ts": uses("./auth.ts"),
            "src/server/format.contract.test.ts": uses("../format.ts"),
            "src/server/session.contract.test.ts": lines(
              'import { readFileSync } from "node:fs";',
              'import { value } from "./auth.ts";',
              "export const checked = [readFileSync, value];",
            ),
            "src/format.contract.test.ts": uses("./format.ts"),
            "src/format.oracle.test.ts": uses("./format.ts"),
            "src/format.test.ts": uses("./format.ts"),
            "src/card.contract.test.tsx": lines(
              'import { render } from "@testing-library/react";',
              'import { JSDOM } from "jsdom";',
              'import { value } from "./format.ts";',
              "export const checked = [render, JSDOM, value];",
            ),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BOUNDARY)).toEqual(
          hits(WEB, ["src/server/auth.contract.test.ts", "src/server/format.contract.test.ts"]),
        );
        expect(messageOf(diags, BOUNDARY, `${WEB}/src/server/auth.contract.test.ts`)).toContain(
          "reaches a real boundary",
        );
        expect(hitsFrom(diags, PLACEMENT)).toEqual(
          hits(WEB, ["src/format.oracle.test.ts", "src/format.test.ts"]),
        );
        expect(hitsFrom(diags, DOM)).toEqual({ [`${WEB}/src/card.contract.test.tsx`]: 2 });
      },
    ),
  );
});

describe("contract tests of a ui workspace with checkUiBrowserPureModules: true", () => {
  test(
    "go only under ui.serverPaths, reach a real boundary, and leave a ui library without tests",
    linted(
      {
        config: configOf({ checkUiBrowserPureModules: true }),
        files: {
          ...BASE,
          ...within(WEB, {
            "src/format.ts": VALUE,
            "src/server/auth.ts": VALUE,
            "src/format.contract.test.ts": uses("./format.ts"),
            "src/files.contract.test.ts": uses("node:fs", "readFileSync"),
            "src/server/auth.contract.test.ts": uses("./auth.ts"),
            "src/server/files.contract.test.ts": uses("node:fs", "readFileSync"),
          }),
          ...within(KIT, {
            "src/tokens.ts": VALUE,
            "src/tokens.contract.test.ts": uses("./tokens.ts"),
            "src/tokens.test.ts": uses("./tokens.ts"),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, PLACEMENT)).toEqual({
          ...hits(WEB, ["src/format.contract.test.ts", "src/files.contract.test.ts"]),
          ...hits(KIT, ["src/tokens.contract.test.ts", "src/tokens.test.ts"]),
        });
        expect(hitsFrom(diags, BOUNDARY)).toEqual({
          ...hits(WEB, ["src/format.contract.test.ts", "src/server/auth.contract.test.ts"]),
          ...hits(KIT, ["src/tokens.contract.test.ts"]),
        });
        expect(messageOf(diags, PLACEMENT, `${KIT}/src/tokens.test.ts`)).toContain(
          "this ui workspace has no ui.serverPaths and holds no tests, so move pure logic into a shared package that owns oracle tests, or drive the page from an E2E workspace",
        );
      },
    ),
  );
});

const rulesOf = (
  thinShell: Parameters<typeof Starship.thinShell>[0] | undefined,
  rules: Readonly<Record<string, "warn">> = {},
) =>
  toOxlintConfig(
    Starship.define({
      workspaces: { packages: PACKAGES },
      packs: [
        Starship.core(),
        Starship.oracle(),
        ...(thinShell === undefined ? [] : [Starship.thinShell(thinShell)]),
      ],
    }),
    {
      root: scratchProject(BASE),
      jsPlugins: [ORACLE_PLUGIN],
      extraRules: {
        ...rules,
        "oracle/require-oracle-tests": ["error", { harnesses: ["@example/testing"] }],
      },
    },
  ).rules;

describe("toOxlintConfig", () => {
  const RULES = ["oracle/require-oracle-tests", "starship/contract-boundary"] as const;
  test("passes checkUiBrowserPureModules to both test-kind rules only when it is true", () => {
    for (const rule of RULES) {
      for (const thinShell of [undefined, {}, { checkUiBrowserPureModules: false }]) {
        expect(rulesOf(thinShell)?.[rule], rule).not.toHaveProperty([
          1,
          "checkUiBrowserPureModules",
        ]);
      }
      expect(rulesOf({ checkUiBrowserPureModules: true })?.[rule], rule).toEqual([
        "error",
        expect.objectContaining({ checkUiBrowserPureModules: true }),
      ]);
    }
  });

  test("keeps checkUiBrowserPureModules when extraRules changes the level or another option", () => {
    const rules = rulesOf(
      { checkUiBrowserPureModules: true },
      { "starship/contract-boundary": "warn" },
    );
    expect(rules?.["starship/contract-boundary"]).toEqual([
      "warn",
      expect.objectContaining({ checkUiBrowserPureModules: true }),
    ]);
    expect(rules?.["oracle/require-oracle-tests"]).toEqual([
      "error",
      expect.objectContaining({
        checkUiBrowserPureModules: true,
        harnesses: ["@example/testing"],
      }),
    ]);
  });
});
