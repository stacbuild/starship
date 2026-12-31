import type { RuleMeta } from "../core/index.ts";

export const DEADCODE_RULE_META = {
  "starship/dead-file": {
    id: "starship/dead-file",
    why: "Every source file in a workspace is reachable from an entry (a package export, a bin, a script, a config, a test, or a file a tool loads by path), so code nothing runs never ships, rots, or misleads a reader.",
    ways: [
      { safety: "safe", text: "Delete the file." },
      {
        safety: "care",
        text: "If a tool loads the file by a path Starship cannot see, add that path to Starship.deadCode({ entry }).",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the file waits for its first caller.",
      },
    ],
    example: {
      finding: "packages/orders/src/legacy.ts is reachable from no entry",
      fixed: "packages/orders/src/legacy.ts is deleted",
    },
  },
  "starship/misnamed-test-file": {
    id: "starship/misnamed-test-file",
    why: "Do not delete this file: it is a test. No entry reaches it because its name lacks a canonical test suffix, so Starship's test rules skip it. A file counts as a misnamed test when it is named *.e2e.*, *.e2e-spec.*, or *.e2e-test.*, or when it imports a test runner such as bun:test, @playwright/test, or vitest. The files it imports count as reached.",
    ways: [
      {
        safety: "safe",
        text: "Rename the file to the suffix of its kind: *.e2e.test.* for an end-to-end test, *.contract.test.* for a contract test, or *.oracle.test.* for an oracle. Update the file pattern of the test runner, such as testMatch in playwright.config.ts, in the same change.",
      },
      {
        safety: "care",
        text: "While you migrate many files, add their paths to Starship.deadCode({ entry }), and remove each path once its files are renamed.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry when the rename has to wait.",
      },
    ],
    example: {
      finding:
        "apps/web/e2e/login.e2e.ts is a test file under a name Starship does not recognize; do not delete it: rename it to login.e2e.test.ts, or list it in Starship.deadCode({ entry }) while you migrate",
      fixed: "apps/web/e2e/login.e2e.ts is renamed to apps/web/e2e/login.e2e.test.ts",
    },
  },
  "starship/shared-single-consumer": {
    id: "starship/shared-single-consumer",
    why: "A shared package holds code that several workspaces run. A function that one domain, vendor, shared, or ui package alone imports belongs in that package, next to the code it serves. A service package may be the only importer, because it extracts pure logic into a shared package for strict oracle ownership. So may a ui package when Starship.thinShell({ checkUiBrowserPureModules: true }) bans pure modules there, or when Starship.deadCode({ allowSingleUiConsumer }) lists the file. Types, schemas, errors, service tags, constants, wire packages, and code the shared package itself uses are never reported.",
    ways: [
      {
        safety: "safe",
        text: "Move the declaration and its tests into the package that imports it, then delete the export from the shared package.",
      },
      {
        safety: "care",
        text: "If another workspace holds its own copy of the function, import the shared one there and delete the copy.",
      },
      {
        safety: "care",
        text: "If the file is a browser security module that strict oracles own and one ui package wraps on purpose, such as card-capture messaging or session isolation, add its path to Starship.deadCode({ allowSingleUiConsumer }). The list exempts ui importers only.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while a second consumer is on its way.",
      },
    ],
    example: {
      finding:
        "packages/money/src/round.ts exports roundCents, which @acme/orders (domain) alone uses; move it from shared package @acme/money into @acme/orders",
      fixed:
        "packages/orders/src/round.ts declares roundCents, and @acme/money no longer exports it",
    },
  },
  "starship/unused-export": {
    id: "starship/unused-export",
    why: "A module exports only what another reached module imports, so its public surface shows what callers rely on and a refactor never keeps an export alive for nobody.",
    ways: [
      { safety: "safe", text: "Drop the export keyword when the file still uses the name." },
      { safety: "safe", text: "Delete the declaration when nothing uses it." },
      {
        safety: "care",
        text: "If a tool reads the export by path, add the file to Starship.deadCode({ entry }) or ignore.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the export waits for its first caller.",
      },
    ],
    example: {
      finding:
        "packages/orders/src/total.ts exports roundCents, which no reached module imports; drop the export keyword, since the file uses it",
      fixed: "function roundCents is no longer exported",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type DeadCodeRuleId = keyof typeof DEADCODE_RULE_META;
