import type { RuleMeta } from "../core/index.ts";

export const PARSER_TEST_WAYS: RuleMeta["ways"] = [
  {
    safety: "care",
    text: "Import the parser from src/parsers/**, run it on a saved page, response, or document, and compare the parsed value.",
  },
  {
    safety: "care",
    text: "Save the live response as a fixture, or move the test that needs the live site to src/http/**.",
  },
];

const PARSER_COVERAGE_WAYS: RuleMeta["ways"] = [
  {
    safety: "care",
    text: "Add <name>.contract.test.<ext> beside the parser, and run the parser there on saved pages, responses, or documents.",
  },
  {
    safety: "safe",
    text: "Delete the file when nothing uses it.",
  },
  {
    safety: "care",
    text: "Move a rule that every parser shares out of src/parsers/**, such as to src/_shared/**, and let an oracle own it.",
  },
];

export const CONTRACT_LINT_RULE_META = {
  "starship/contract-boundary": {
    id: "starship/contract-boundary",
    why: "A contract test exists to check our code against a real boundary; in a domain, vendor, shared, service, or ui workspace, one that touches no database, HTTP, file system, process, or declared boundary module is an oracle in disguise. Under src/drivers/** of a vendor package that declares vendor: { drivers: true }, a value import of Playwright, Patchright, or Puppeteer is a boundary too, and the database is one only when the package declares a db slice. A vendor package that declares vendor: { parsers: true } is different under src/parsers/**: no oracle owns those files, so a contract test there imports a parser, runs it on saved fixtures, and reaches no database or HTTP. Platform and tooling workspaces are exempt, since their boundary is an SDK, a host runtime, or the toolchain.",
    ways: [
      {
        safety: "safe",
        text: "In a domain, vendor, or shared workspace, rename the file to <name>.oracle.test.<ext> and state its rules as oracle laws.",
      },
      {
        safety: "care",
        text: "In a service or ui workspace, move the pure logic the test checks into a domain, vendor, platform, or shared package that holds its oracle.",
      },
      {
        safety: "care",
        text: "Exercise the real boundary directly, or through a *.testkit.* module that opens it, such as a database from @stacbuild/starship/testing/postgres, or a browser from Playwright for a driver under src/drivers/**.",
      },
      {
        safety: "person",
        text: "Ask the owner to list the harness module in Starship.oracle contractBoundaries.",
      },
    ],
    example: {
      finding: "src/repo/orders.contract.test.ts imports only the pure pricing module",
      fixed: "src/repo/orders.contract.test.ts opens a test database through the Postgres harness",
    },
  },
  "starship/require-parser-tests": {
    id: "starship/require-parser-tests",
    why: "A vendor package that declares vendor: { parsers: true } takes src/parsers/** out of strict oracle ownership, so a parser that no contract test loads has no check at all. Every production file there that holds runtime code has to be imported by a *.contract.test.* file under src/parsers/**, directly or through other files of the package. A file that declares only types passes.",
    ways: PARSER_COVERAGE_WAYS,
    example: {
      finding: "packages/sellers/src/parsers/shopify/json-ld.ts, which no contract test imports",
      fixed:
        "packages/sellers/src/parsers/shopify/shopify.contract.test.ts runs ./index.ts, which imports ./json-ld.ts, on a saved page",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
