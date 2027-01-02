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

export const SCHEMA_TEST_WAYS: RuleMeta["ways"] = [
  {
    safety: "care",
    text: "Import the schema from src/schemas/**, decode and encode a fixture with it, and check a value it has to reject.",
  },
  {
    safety: "care",
    text: "Save the live payload as a fixture, or move the test that needs the database or a server to the package that owns that I/O.",
  },
];

export const READ_TEST_WAYS: RuleMeta["ways"] = [
  {
    safety: "care",
    text: "Import the read from src/reads/**, run its projection on fixture rows or an in-memory Layer of its port, and compare the result.",
  },
  {
    safety: "care",
    text: "To check the query itself, open Postgres through @stacbuild/starship/testing/postgres in a domain package that declares a db slice.",
  },
  {
    safety: "care",
    text: "Move a test that needs HTTP to src/http/**.",
  },
];

export const UI_BROWSER_TEST_WAYS: RuleMeta["ways"] = [
  {
    safety: "care",
    text: "Import the browser module under test, such as ./format.ts, and compare the text, tokens, or values it returns.",
  },
  {
    safety: "care",
    text: "Move a test of a file under ui.serverPaths next to that file, and reach a real boundary there.",
  },
  {
    safety: "care",
    text: "Move a test that needs the database to the package that owns the queries.",
  },
  {
    safety: "care",
    text: "Move a test of another package's code to that package, and state a business rule there as an oracle law.",
  },
];

const READ_COVERAGE_WAYS: RuleMeta["ways"] = [
  {
    safety: "care",
    text: "Add <name>.contract.test.<ext> beside the read, and run its projection there on fixture rows or against the package's db slice.",
  },
  {
    safety: "care",
    text: "Import the read from the adapter under src/repo/** that implements its port, and check both in that adapter's contract test.",
  },
  {
    safety: "safe",
    text: "Delete the file when nothing uses it.",
  },
  {
    safety: "care",
    text: "Move a business rule out of src/reads/** into the domain core, and let an oracle own it.",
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
    why: "A contract test exists to check our code against a real boundary; in a domain, vendor, shared, service, or ui workspace, one that touches no database, HTTP, file system, process, or declared boundary module is an oracle in disguise. Under src/drivers/** of a vendor package that declares vendor: { drivers: true }, a value import of Playwright, Patchright, or Puppeteer is a boundary too, and the database is one only when the package declares a db slice. A vendor package that declares vendor: { parsers: true } is different under src/parsers/**: no oracle owns those files, so a contract test there imports a parser, runs it on saved fixtures, and reaches no database or HTTP. src/schemas/** of a shared package that declares shared: { schemas: true } works the same way with schemas. Under src/reads/** of a domain package that declares domain: { reads: true }, a contract test runs a read on fixtures or on the database, which it may open only when the package declares a db slice, and reaches no HTTP. In the browser files of a ui workspace, everything outside ui.serverPaths, a contract test checks presentation code such as formatting, copy, and visual tokens instead: it imports a browser production file of that workspace and no file under ui.serverPaths, and reaches no database. Starship.thinShell({ checkUiBrowserPureModules: true }) bans that code from ui, so a contract test there needs a real boundary again. Platform and tooling workspaces are exempt, since their boundary is an SDK, a host runtime, or the toolchain.",
    ways: [
      {
        safety: "safe",
        text: "In a domain, vendor, or shared workspace, rename the file to <name>.oracle.test.<ext> and state its rules as oracle laws.",
      },
      {
        safety: "care",
        text: "In a service workspace or under ui.serverPaths, move the pure logic the test checks into a domain, vendor, platform, or shared package that holds its oracle.",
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
  "starship/require-read-tests": {
    id: "starship/require-read-tests",
    why: "A domain package that declares domain: { reads: true } takes src/reads/** out of strict oracle ownership, so a read model that no contract test loads has no check at all. Every production file there that holds runtime code has to be imported by a *.contract.test.* file under src/reads/** or src/repo/**, directly or through other files of the package. A file that declares only types passes.",
    ways: READ_COVERAGE_WAYS,
    example: {
      finding: "packages/orders/src/reads/totals.ts, which no contract test imports",
      fixed:
        "packages/orders/src/repo/dashboard.contract.test.ts runs ./dashboard.ts, which imports ../reads/dashboard.ts and, through it, ../reads/totals.ts",
    },
  },
  "starship/require-schema-tests": {
    id: "starship/require-schema-tests",
    why: "No oracle owns src/schemas/** of a shared package that declares shared: { schemas: true }, so contract tests there are the only check that each schema accepts and rejects the right input.",
    ways: [
      {
        safety: "care",
        text: "Add a *.contract.test.ts file under src/schemas/ that imports the schema, decodes valid input, and expects invalid input to fail.",
      },
      {
        safety: "care",
        text: "Import the schema file from a contract test under src/schemas/ that exists, directly or through a testkit or an index file.",
      },
      { safety: "care", text: "Delete the schema when nothing uses it." },
    ],
    example: {
      finding: "src/schemas/fee.ts exports Fee, and no contract test under src/schemas/ loads it",
      fixed:
        'src/schemas/fee.contract.test.ts imports Fee from "./fee.ts" and decodes a valid and an invalid fee',
    },
  },
  "starship/schema-module-only": {
    id: "starship/schema-module-only",
    why: "No oracle owns src/schemas/** of a shared package that declares shared: { schemas: true }, so a business function exported there goes unchecked. The rest of the package builds on those schemas, so an import back into it, a type included, makes the two depend on each other.",
    ways: [
      {
        safety: "safe",
        text: "Export the curried runner, `export const decodeFee = Schema.decodeUnknownOption(Fee)`, instead of a function that calls it.",
      },
      {
        safety: "care",
        text: "Move a business function, a service, a Layer, or an Effect out of src/schemas/ into the core of the shared package, where an oracle owns it, and import the schema there.",
      },
      {
        safety: "care",
        text: "Keep a function that only a schema needs private, and pass it to Schema.makeFilter, SchemaTransformation.transform, or SchemaGetter.",
      },
      {
        safety: "care",
        text: "Move a schema or constant that src/schemas/ imports from the core into src/schemas/, and import it from both sides.",
      },
    ],
    example: {
      finding: "src/schemas/fee.ts: export const feeOf = (cents: number) => cents * 0.03",
      fixed:
        "src/schemas/fee.ts exports the Fee schema, src/fee.ts exports feeOf, and an oracle owns src/fee.ts",
    },
  },
  "starship/no-test-imports": {
    id: "starship/no-test-imports",
    why: "Production code ships to users; a test file or testkit it imports drags test runners, fixtures, and fakes into the build.",
    ways: [
      {
        safety: "care",
        text: "Move the shared value into a production module and import it from both sides.",
      },
      {
        safety: "care",
        text: "Pass the fake in through a Layer at the test's composition root.",
      },
    ],
    example: {
      finding: 'src/orders.ts imports "./orders.testkit.ts"',
      fixed: "src/orders.testkit.ts imports src/orders.ts, never the reverse",
    },
  },
  "starship/oracle-purity": {
    id: "starship/oracle-purity",
    why: "An oracle runs its code thousands of times, once for each generated history and mutant; with a database behind it, that takes minutes and gigabytes, and the verdict depends on the engine as well as on the code. Adapters under src/repo/** and src/http/**, src/reads/** of a domain package that declares domain: { reads: true }, src/schemas/** of a shared package that declares shared: { schemas: true }, and src/parsers/** or src/drivers/** of a vendor package that declares vendor: { parsers: true } or vendor: { drivers: true }, are checked by contract tests, so no oracle owns them.",
    ways: [
      {
        safety: "care",
        text: "Have the code require an Effect service, and provide a fake Layer that keeps its state in memory.",
      },
      {
        safety: "care",
        text: "Move the decision out of src/repo/, src/http/, or src/drivers/ into a pure function, and let the oracle own that.",
      },
      {
        safety: "care",
        text: "Remove the src/parsers/** entry from `owns`, and check that parser on saved fixtures in a *.contract.test.* file under src/parsers/**. A rule that every seller has to keep belongs in a module outside src/parsers/**, such as src/_shared/**, and an oracle owns it there.",
      },
      {
        safety: "care",
        text: "Remove the src/reads/** or src/schemas/** entry from `owns`, and check that file in a *.contract.test.* file beside it. A business rule belongs outside those directories, where an oracle owns it.",
      },
      {
        safety: "care",
        text: "Check SQL, triggers, and row security in a *.contract.test.* file against a real database.",
      },
      {
        safety: "person",
        text: "Ask the owner to list a package whose product is a client-side SQLite store in Starship.oracle allowEmbeddedSqlite.",
      },
    ],
    example: {
      finding:
        'src/orders.oracle.test.ts reaches a database engine ("@electric-sql/pglite") through packages/db/src/memory.testkit.ts',
      fixed:
        "src/orders.oracle.test.ts provides an in-memory Layer for the Orders port, and src/repo/orders.contract.test.ts opens Postgres",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
