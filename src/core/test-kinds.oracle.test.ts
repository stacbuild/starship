import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Result, Schema, String } from "effect";
import type { StarshipKind } from "./schema.ts";
import type { TestPlacement } from "./test-kinds.ts";

const loaded = async <A>(load: () => Promise<A>): Promise<A | "threw"> => {
  try {
    return await load();
  } catch {
    return "threw";
  }
};

const testKinds = await loaded(() => import("./test-kinds.ts"));

const LAW = {
  statement: Array.join(
    [
      "A test file's name gives its kind, in any letter case.",
      "- An oracle, contract, or e2e part before the test suffix sets it.",
      "- Any other test or spec file is generic.",
      "- Other files have no kind and go anywhere.",
      "Each file glob matches exactly what its predicate accepts.",
      "Production files are source files but not declarations, tests, or testkits.",
      "E2E workspaces take only e2e tests. Others refuse those and generic tests:",
      "- Platform and tooling allow the rest.",
      "- Domain and vendor limit contract tests to src/repo and src/http.",
      "- A domain with reads turned on also allows them in src/reads.",
      "- A vendor with parsers turned on also allows them in src/parsers.",
      "- A vendor with drivers turned on also allows them in src/drivers.",
      "- Shared allows only oracle tests, and service only contract tests.",
      "- Shared with schemas turned on also allows contract tests in src/schemas.",
      "- Ui allows only contract tests. When browser pure modules are banned, they go only under its server paths.",
      "A refusal gives a reason, the file, and allowed paths.",
      "A generic refusal suggests only allowed kinds.",
    ],
    "\n",
  ),
  authority:
    "Starship M3 blueprint, sections 1 (file-kind grammar: oracle, contract, e2e, generic, testkit, and production files, case-insensitive as today) and 2 (the placement table of oracle/require-oracle-tests v2 by workspace kind, ui.serverPaths, and declared E2E workspace); starship#48, items 3 and 4 (service and ui kinds, which hold no oracle tests); starship#225 (contract tests in src/parsers of a vendor with parsers turned on); starship#228 (contract tests in src/drivers of a vendor with drivers turned on); starship#231 (contract tests in src/reads of a domain with reads turned on); starship#232 (contract tests in src/schemas of a shared package with schemas turned on); starship#234 (contract tests anywhere in a ui workspace, unless the thin-shell pack bans pure modules in its browser files).",
  limits:
    "Paths use forward slashes and come from fixed pools of twenty-five directories, thirteen name stems, ten suffixes, and ten extensions in lower, upper, or title case; no basename starts with a dot, since glob engines differ on dotfiles. Globs are judged by a reference matcher for **/, *, {a,b}, and [xX], not by Bun, Oxlint, or Turbo. ui.serverPaths come from a pool of four lists, one with a * glob. The ban on pure modules in browser files is on, off, or left out.",
} satisfies OracleLaw;

const SOURCE_EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];

type Kind = "oracle" | "contract" | "e2e" | "generic";

const KIND_WORDS: ReadonlyMap<string, Kind> = new Map([
  ["oracle", "oracle"],
  ["contract", "contract"],
  ["e2e", "e2e"],
]);

const WORKSPACE_KINDS: ReadonlyArray<StarshipKind> = [
  "service",
  "ui",
  "domain",
  "vendor",
  "platform",
  "shared",
  "tooling",
];

const DIRS = [
  "",
  "src",
  "src/repo",
  "src/repo/deep",
  "src/http",
  "./src/http",
  "lib/src/repo",
  "src/repository",
  "src/httpd",
  "src/server",
  "src/server/api",
  "src/a/server",
  "src/serverless",
];

const PARSER_DIRS = ["src/parsers", "src/parsers/shopify", "src/parsersx"];

const DRIVER_DIRS = ["src/drivers", "src/drivers/shopify", "src/driversx"];

const READ_DIRS = ["src/reads", "src/reads/orders", "src/readsx"];

const SCHEMA_DIRS = ["src/schemas", "src/schemas/orders", "src/schemasx"];

const BROWSER_DIRS = ["", "src", "src/repo", "src/server", "src/server/api", "src/serverless"];

const OPT_IN_DIRS = [...PARSER_DIRS, ...DRIVER_DIRS, ...READ_DIRS, ...SCHEMA_DIRS];

const STEMS = [
  "a",
  "a.oracle",
  "a.contract",
  "a.e2e",
  "a.smoke",
  "a.oracle-x",
  "a.oracle.smoke",
  "a.testkit",
  "oracle",
  "contract",
  "a.b",
  "a_x",
  "a.d",
];

const SUFFIXES = [
  "",
  ".test",
  ".spec",
  "_test",
  "_spec",
  ".testkit",
  ".d",
  ".test.d",
  ".tests",
  "-test",
];

const EXTENSIONS = [...SOURCE_EXTENSIONS, "json", "css"];

const CASINGS = ["lower", "upper", "title"] as const;

type Casing = (typeof CASINGS)[number];

const UI_PATHS: ReadonlyArray<ReadonlyArray<string>> = [
  ["src/server"],
  ["src/server", "src/*/server"],
  ["src/server/api"],
  [],
];

type FileCase = {
  readonly dir: string;
  readonly stem: string;
  readonly suffix: string;
  readonly extension: string;
  readonly casing: Casing;
};

type Query = {
  readonly file: FileCase;
  readonly kind: StarshipKind;
  readonly ui: ReadonlyArray<string> | null;
  readonly parsers: boolean | null;
  readonly drivers: boolean | null;
  readonly reads: boolean | null;
  readonly schemas: boolean | null;
  readonly browser: boolean | null;
  readonly e2e: boolean | null;
};

type History = {
  readonly queries: ReadonlyArray<Query>;
};

const titled = (name: string): string =>
  Array.join(
    Array.map(
      String.split(name, "."),
      (part) => String.toUpperCase(String.slice(0, 1)(part)) + String.slice(1)(part),
    ),
    ".",
  );

const CASED: Readonly<Record<Casing, (name: string) => string>> = {
  lower: (name) => name,
  upper: (name) => String.toUpperCase(name),
  title: titled,
};

const pathOf = (file: FileCase): string => {
  const name = CASED[file.casing](`${file.stem}${file.suffix}.${file.extension}`);
  return file.dir === "" ? name : `${file.dir}/${name}`;
};

type Grammar = {
  readonly kind: Kind | null;
  readonly testkit: boolean;
  readonly declaration: boolean;
  readonly source: boolean;
  readonly last: string;
  readonly named: number;
};

const grammarOf = (path: string): Grammar => {
  const parts = String.split(String.toLowerCase(String.split(path, "/").at(-1) ?? ""), ".");
  const named = parts.slice(0, -1);
  const last = named.at(-1) ?? "";
  const sourceExtension = named.length > 0 && SOURCE_EXTENSIONS.includes(parts.at(-1) ?? "");
  const dotted = (word: string): boolean => named.length > 1 && last === word;
  const test =
    sourceExtension &&
    (dotted("test") ||
      dotted("spec") ||
      String.endsWith("_test")(last) ||
      String.endsWith("_spec")(last));
  const word = dotted("test") && named.length > 2 ? named.at(-2) : undefined;
  const kind: Kind | null = test
    ? ((word === undefined ? undefined : KIND_WORDS.get(word)) ?? "generic")
    : null;
  const declaration = sourceExtension && dotted("d");
  return {
    kind,
    testkit: sourceExtension && dotted("testkit"),
    declaration,
    source: sourceExtension && !declaration,
    last,
    named: named.length,
  };
};

const flagsOf = (grammar: Grammar): ReadonlyArray<boolean> => [
  grammar.kind !== null,
  grammar.kind === "oracle",
  grammar.kind === "contract",
  grammar.kind === "e2e",
  grammar.testkit,
  grammar.kind !== null || grammar.testkit,
  grammar.declaration,
  grammar.source,
  grammar.source && grammar.kind === null && !grammar.testkit,
];

const globVerdictsOf = (grammar: Grammar): ReadonlyArray<boolean> => [
  grammar.kind !== null,
  grammar.kind === "oracle",
  grammar.kind === "contract",
  grammar.kind === "e2e",
  grammar.testkit,
];

type Column = "e2e-workspace" | "ui-with-browser-ban" | StarshipKind;

type Place = "anywhere" | "server-paths" | "adapter-paths" | "schema-paths" | "nowhere";

const PLACEMENT_TABLE: Readonly<Record<Column, Readonly<Record<Kind, Place>>>> = {
  "e2e-workspace": { oracle: "nowhere", contract: "nowhere", e2e: "anywhere", generic: "nowhere" },
  service: { oracle: "nowhere", contract: "anywhere", e2e: "nowhere", generic: "nowhere" },
  ui: { oracle: "nowhere", contract: "anywhere", e2e: "nowhere", generic: "nowhere" },
  "ui-with-browser-ban": {
    oracle: "nowhere",
    contract: "server-paths",
    e2e: "nowhere",
    generic: "nowhere",
  },
  domain: { oracle: "anywhere", contract: "adapter-paths", e2e: "nowhere", generic: "nowhere" },
  vendor: { oracle: "anywhere", contract: "adapter-paths", e2e: "nowhere", generic: "nowhere" },
  platform: { oracle: "anywhere", contract: "anywhere", e2e: "nowhere", generic: "nowhere" },
  shared: { oracle: "anywhere", contract: "schema-paths", e2e: "nowhere", generic: "nowhere" },
  tooling: { oracle: "anywhere", contract: "anywhere", e2e: "nowhere", generic: "nowhere" },
};

const REFUSAL_OF_KIND: Readonly<Record<Kind, string>> = {
  oracle: "oracle-disallowed",
  contract: "contract-disallowed",
  e2e: "e2e-disallowed",
  generic: "generic-name",
};

const ADAPTER_DIRS = ["src/repo", "src/http"];

const adapterDirs = ({ kind, parsers, drivers, reads }: Query): ReadonlyArray<string> =>
  kind === "vendor"
    ? [
        ...ADAPTER_DIRS,
        ...(parsers === true ? ["src/parsers"] : []),
        ...(drivers === true ? ["src/drivers"] : []),
      ]
    : [...ADAPTER_DIRS, ...(reads === true ? ["src/reads"] : [])];

const schemaDirs = ({ schemas }: Query): ReadonlyArray<string> =>
  schemas === true ? ["src/schemas"] : [];

const segmentsOf = (path: string): ReadonlyArray<string> =>
  Array.filter(String.split(path, "/"), (segment) => segment !== "" && segment !== ".");

const segmentMatches = (pattern: string, segment: string): boolean =>
  new RegExp(
    `^${String.replaceAll("*", ".*")(String.replaceAll(/[.+^${}()|[\]\\]/g, globalThis.String.raw`\$&`)(pattern))}$`,
  ).test(segment);

const within = (prefix: string, path: string): boolean => {
  const head = segmentsOf(prefix);
  const segments = segmentsOf(path);
  return (
    head.length <= segments.length &&
    Array.every(head, (pattern, index) => segmentMatches(pattern, segments[index] ?? ""))
  );
};

const columnOf = ({ e2e, kind, browser }: Query): Column => {
  if (e2e === true) {
    return "e2e-workspace";
  }
  return kind === "ui" && browser === true ? "ui-with-browser-ban" : kind;
};

type PlacementVerdict =
  | { readonly allowed: true }
  | {
      readonly allowed: boolean | null;
      readonly reason: string | null;
      readonly missing: ReadonlyArray<string>;
      readonly clean: boolean;
    };

const CONTRACT_PATHS: Readonly<Record<Column, (query: Query) => ReadonlyArray<string>>> = {
  "e2e-workspace": () => [],
  service: () => [],
  ui: () => [],
  "ui-with-browser-ban": (query) => query.ui ?? [],
  domain: (query) => adapterDirs(query),
  vendor: (query) => adapterDirs(query),
  platform: () => [],
  shared: (query) => schemaDirs(query),
  tooling: () => [],
};

type Mentions = {
  readonly needs: ReadonlyArray<string>;
  readonly bans: ReadonlyArray<string>;
};

const SUGGESTED_KINDS: ReadonlyArray<Kind> = ["oracle", "contract"];

const SERVER_PATHS_FIELD = "ui.serverPaths";

const mentionsOf = (query: Query): Mentions => {
  const path = pathOf(query.file);
  const kind = grammarOf(path).kind;
  const column = columnOf(query);
  if (kind !== "generic" || column === "e2e-workspace") {
    return {
      needs: [path, ...(kind === "contract" ? CONTRACT_PATHS[column](query) : [])],
      bans: [],
    };
  }
  const allows = (name: Kind): boolean => {
    const place = PLACEMENT_TABLE[column][name];
    return place === "server-paths" || place === "schema-paths"
      ? CONTRACT_PATHS[column](query).length > 0
      : place !== "nowhere";
  };
  const suggested = (allowed: boolean): ReadonlyArray<string> =>
    Array.flatMap(SUGGESTED_KINDS, (name) =>
      allows(name) === allowed ? [`<name>.${name}.test.<ext>`] : [],
    );
  const names = suggested(true);
  return {
    needs: [
      path,
      ...(names.length === 0 ? ["shared", "E2E workspace"] : names),
      ...(column === "ui-with-browser-ban" ? [SERVER_PATHS_FIELD] : []),
    ],
    bans: [...suggested(false), ...(column === "ui" ? [SERVER_PATHS_FIELD] : [])],
  };
};

const placementOf = (query: Query): PlacementVerdict => {
  const path = pathOf(query.file);
  const kind = grammarOf(path).kind;
  if (kind === null) {
    return { allowed: true };
  }
  const column = columnOf(query);
  const place = PLACEMENT_TABLE[column][kind];
  const allowed =
    place === "anywhere" ||
    (place === "server-paths" && Array.some(query.ui ?? [], (prefix) => within(prefix, path))) ||
    (place === "adapter-paths" &&
      Array.some(adapterDirs(query), (prefix) => within(prefix, path))) ||
    (place === "schema-paths" && Array.some(schemaDirs(query), (prefix) => within(prefix, path)));
  return allowed
    ? { allowed: true }
    : {
        allowed: false,
        reason: column === "e2e-workspace" ? "non-e2e-in-e2e-workspace" : REFUSAL_OF_KIND[kind],
        missing: [],
        clean: true,
      };
};

type Expected = {
  readonly kinds: ReadonlyArray<Kind | null>;
  readonly flags: ReadonlyArray<ReadonlyArray<boolean>>;
  readonly globs: ReadonlyArray<ReadonlyArray<boolean>>;
  readonly placements: ReadonlyArray<PlacementVerdict>;
  readonly mentions: ReadonlyArray<Mentions>;
};

const attempt = <A>(run: () => A): A | "threw" => {
  try {
    return run();
  } catch {
    return "threw";
  }
};

const observed = (
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
): Observation | undefined =>
  Option.getOrUndefined(
    Array.findFirst(observations, (observation) => observation.checkpoint === checkpoint),
  );

const GLOB_SPECIAL = /[.+?^$()|\\]/g;

const globSource = (glob: string): string => {
  let source = "";
  let index = 0;
  while (index < glob.length) {
    const rest = String.slice(index)(glob);
    const close = Option.getOrElse(
      String.indexOf(String.startsWith("[")(rest) ? "]" : "}")(rest),
      () => -1,
    );
    if (String.startsWith("**/")(rest)) {
      source += "(?:[^/]*/)*";
      index += 3;
    } else if (String.startsWith("*")(rest)) {
      source += "[^/]*";
      index += 1;
    } else if (String.startsWith("{")(rest) && close > 0) {
      source += `(?:${Array.join(Array.map(String.split(String.slice(1, close)(rest), ","), globSource), "|")})`;
      index += close + 1;
    } else if (String.startsWith("[")(rest) && close > 0) {
      source += String.slice(0, close + 1)(rest);
      index += close + 1;
    } else {
      source += String.replaceAll(
        GLOB_SPECIAL,
        globalThis.String.raw`\$&`,
      )(String.slice(0, 1)(rest));
      index += 1;
    }
  }
  return source;
};

const globMatches = (glob: string): ((path: string) => boolean) => {
  const pattern = new RegExp(`^${globSource(glob)}$`);
  return (path) => pattern.test(path);
};

const PlacementRecord = Schema.Struct({
  allowed: Schema.NullOr(Schema.Boolean),
  reason: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
});

type PlacementRecord = typeof PlacementRecord.Type;

const recordOf = (placement: TestPlacement): PlacementRecord =>
  placement.allowed
    ? { allowed: placement.allowed, reason: null, detail: null }
    : { allowed: placement.allowed, reason: placement.reason, detail: placement.detail };

type ObservedVerdict = PlacementVerdict | "unreadable";

const verdictOf = (value: unknown, mentions: Mentions): ObservedVerdict => {
  const record = Result.getOrUndefined(Schema.decodeUnknownResult(PlacementRecord)(value));
  if (record === undefined) {
    return "unreadable";
  }
  const detail = record.detail ?? "";
  return record.allowed === true && record.reason === null && record.detail === null
    ? { allowed: true }
    : {
        allowed: record.allowed,
        reason: record.reason,
        missing: Array.filter(mentions.needs, (mention) => !String.includes(mention)(detail)),
        clean:
          record.detail !== null &&
          !String.includes("undefined")(detail) &&
          !String.includes("\n")(detail) &&
          !Array.some(mentions.bans, (ban) => String.includes(ban)(detail)),
      };
};

const NO_MENTIONS: Mentions = { needs: [], bans: [] };

const verdictsOf = (
  value: unknown,
  expected: Expected,
): ReadonlyArray<ObservedVerdict> | "unreadable" =>
  Array.isArray(value)
    ? Array.map(value, (item: unknown, index) =>
        verdictOf(item, expected.mentions[index] ?? NO_MENTIONS),
      )
    : "unreadable";

type PlacementInput = {
  kind: StarshipKind;
  fileRelative: string;
  uiServerPaths?: ReadonlyArray<string>;
  vendorParsers?: boolean;
  vendorDrivers?: boolean;
  domainReads?: boolean;
  sharedSchemas?: boolean;
  checkUiBrowserPureModules?: boolean;
  isE2eWorkspace?: boolean;
};

const inputOf = (query: Query): PlacementInput => {
  const input: PlacementInput = { kind: query.kind, fileRelative: pathOf(query.file) };
  if (query.ui !== null) {
    input.uiServerPaths = query.ui;
  }
  if (query.parsers !== null) {
    input.vendorParsers = query.parsers;
  }
  if (query.drivers !== null) {
    input.vendorDrivers = query.drivers;
  }
  if (query.reads !== null) {
    input.domainReads = query.reads;
  }
  if (query.schemas !== null) {
    input.sharedSchemas = query.schemas;
  }
  if (query.browser !== null) {
    input.checkUiBrowserPureModules = query.browser;
  }
  if (query.e2e !== null) {
    input.isE2eWorkspace = query.e2e;
  }
  return input;
};

const G_ORACLE = "oracle-kind";
const G_CONTRACT = "contract-kind";
const G_E2E = "e2e-kind";
const G_OTHER_WORD = "generic-with-another-kind-word";
const G_PLAIN = "generic-plain-test-name";
const G_SPEC = "generic-spec-name";
const G_UNDERSCORE = "generic-underscore-name";
const G_TESTKIT = "testkit-has-no-kind";
const G_DECLARATION = "declaration-is-no-source";
const G_FOREIGN = "foreign-extension-has-no-kind";
const G_PRODUCTION = "production-file";
const G_CASE = "kind-read-in-another-case";
const P_UNKINDED = "file-without-kind-allowed";
const P_E2E_HOME = "e2e-file-in-e2e-workspace-allowed";
const P_E2E_FOREIGN = "other-test-in-e2e-workspace-refused";
const P_GENERIC = "generic-name-refused";
const P_GENERIC_NO_KIND = "generic-name-in-ui-without-server-paths-refused";
const P_E2E_OUTSIDE = "e2e-file-outside-e2e-workspace-refused";
const P_ORACLE = "oracle-file-allowed";
const P_ORACLE_SHELL = "oracle-in-service-or-ui-refused";
const P_CONTRACT_NO_SERVER = "contract-in-ui-without-server-paths-refused";
const P_CONTRACT_FREE = "contract-allowed-anywhere";
const P_CONTRACT_SERVER = "contract-under-server-path-allowed";
const P_CONTRACT_OFF_SERVER = "contract-outside-server-paths-refused";
const P_CONTRACT_ADAPTER = "contract-under-adapter-path-allowed";
const P_CONTRACT_OFF_ADAPTER = "contract-outside-adapter-paths-refused";
const P_CONTRACT_LOOKALIKE = "contract-under-lookalike-adapter-dir-refused";
const P_CONTRACT_SHARED = "contract-in-shared-refused";
const P_CONTRACT_PARSER = "contract-under-parsers-of-parser-vendor-allowed";
const P_CONTRACT_NO_PARSERS = "contract-under-parsers-of-other-workspace-refused";
const P_CONTRACT_DRIVER = "contract-under-drivers-of-driver-vendor-allowed";
const P_CONTRACT_NO_DRIVERS = "contract-under-drivers-of-other-workspace-refused";
const P_CONTRACT_READ = "contract-under-reads-of-read-domain-allowed";
const P_CONTRACT_NO_READS = "contract-under-reads-of-other-workspace-refused";
const P_CONTRACT_SCHEMA = "contract-under-schemas-of-schema-shared-allowed";
const P_CONTRACT_OFF_SCHEMA = "contract-outside-schemas-of-schema-shared-refused";
const P_UI_IGNORED = "ui-server-paths-ignored-outside-ui";
const P_GENERIC_UI = "generic-name-in-ui-without-browser-ban-refused";
const P_CONTRACT_BROWSER = "contract-outside-server-paths-without-browser-ban-allowed";
const P_CONTRACT_BROWSER_ONLY = "contract-in-ui-without-server-paths-or-browser-ban-allowed";
const P_BAN_IGNORED = "browser-ban-ignored-outside-ui";

const grammarStates = (query: Query, grammar: Grammar): ReadonlyArray<string> => {
  const extension = query.file.extension;
  return [
    grammar.kind === "oracle" ? G_ORACLE : "",
    grammar.kind === "contract" ? G_CONTRACT : "",
    grammar.kind === "e2e" ? G_E2E : "",
    grammar.kind === "generic" && grammar.last === "test" && grammar.named > 2 ? G_OTHER_WORD : "",
    grammar.kind === "generic" && grammar.last === "test" && grammar.named === 2 ? G_PLAIN : "",
    grammar.kind === "generic" && grammar.last === "spec" ? G_SPEC : "",
    grammar.kind === "generic" && String.includes("_")(grammar.last) ? G_UNDERSCORE : "",
    grammar.testkit ? G_TESTKIT : "",
    grammar.declaration ? G_DECLARATION : "",
    !SOURCE_EXTENSIONS.includes(extension) && ["test", "testkit"].includes(grammar.last)
      ? G_FOREIGN
      : "",
    grammar.source && grammar.kind === null && !grammar.testkit ? G_PRODUCTION : "",
    grammar.kind !== null && grammar.kind !== "generic" && query.file.casing !== "lower"
      ? G_CASE
      : "",
  ];
};

const placementStates = (query: Query, grammar: Grammar): ReadonlyArray<string> => {
  const expected = placementOf(query);
  const path = pathOf(query.file);
  const place = grammar.kind === null ? null : PLACEMENT_TABLE[columnOf(query)][grammar.kind];
  const lookalike = Array.some(
    ["src/repository", "src/httpd", "src/parsersx", "src/driversx", "src/readsx"],
    (prefix) => within(prefix, path),
  );
  return [
    grammar.kind === null ? P_UNKINDED : "",
    query.e2e === true && grammar.kind === "e2e" ? P_E2E_HOME : "",
    query.e2e === true && grammar.kind !== null && grammar.kind !== "e2e" ? P_E2E_FOREIGN : "",
    query.e2e !== true && grammar.kind === "generic" ? P_GENERIC : "",
    query.e2e !== true &&
    grammar.kind === "generic" &&
    columnOf(query) === "ui-with-browser-ban" &&
    (query.ui ?? []).length === 0
      ? P_GENERIC_NO_KIND
      : "",
    columnOf(query) === "ui" && grammar.kind === "generic" ? P_GENERIC_UI : "",
    columnOf(query) === "ui" && grammar.kind === "contract"
      ? (query.ui ?? []).length === 0
        ? P_CONTRACT_BROWSER_ONLY
        : Array.some(query.ui ?? [], (prefix) => within(prefix, path))
          ? ""
          : P_CONTRACT_BROWSER
      : "",
    query.e2e !== true &&
    query.kind !== "ui" &&
    query.browser === true &&
    grammar.kind === "contract" &&
    expected.allowed === true
      ? P_BAN_IGNORED
      : "",
    query.e2e !== true && grammar.kind === "e2e" ? P_E2E_OUTSIDE : "",
    query.e2e !== true && grammar.kind === "oracle"
      ? place === "nowhere"
        ? P_ORACLE_SHELL
        : P_ORACLE
      : "",
    place === "server-paths" && grammar.kind === "contract" && query.ui === null
      ? P_CONTRACT_NO_SERVER
      : "",
    query.e2e !== true && grammar.kind === "contract" && place === "anywhere"
      ? P_CONTRACT_FREE
      : "",
    place === "server-paths" && grammar.kind === "contract"
      ? expected.allowed === true
        ? P_CONTRACT_SERVER
        : P_CONTRACT_OFF_SERVER
      : "",
    place === "adapter-paths" && grammar.kind === "contract"
      ? expected.allowed === true
        ? P_CONTRACT_ADAPTER
        : lookalike
          ? P_CONTRACT_LOOKALIKE
          : P_CONTRACT_OFF_ADAPTER
      : "",
    place === "adapter-paths" && grammar.kind === "contract" && within("src/parsers", path)
      ? expected.allowed === true
        ? P_CONTRACT_PARSER
        : P_CONTRACT_NO_PARSERS
      : "",
    place === "adapter-paths" && grammar.kind === "contract" && within("src/drivers", path)
      ? expected.allowed === true
        ? P_CONTRACT_DRIVER
        : P_CONTRACT_NO_DRIVERS
      : "",
    place === "adapter-paths" && grammar.kind === "contract" && within("src/reads", path)
      ? expected.allowed === true
        ? P_CONTRACT_READ
        : P_CONTRACT_NO_READS
      : "",
    place === "schema-paths"
      ? expected.allowed === true
        ? P_CONTRACT_SCHEMA
        : query.schemas === true
          ? P_CONTRACT_OFF_SCHEMA
          : P_CONTRACT_SHARED
      : "",
    query.e2e !== true &&
    query.kind !== "ui" &&
    query.ui !== null &&
    grammar.kind === "contract" &&
    !Array.some(query.ui ?? [], (prefix) => within(prefix, path)) &&
    place !== "nowhere"
      ? P_UI_IGNORED
      : "",
  ];
};

const statesOf = (query: Query): ReadonlyArray<string> => {
  const grammar = grammarOf(pathOf(query.file));
  return Array.filter(
    [...grammarStates(query, grammar), ...placementStates(query, grammar)],
    (state) => state !== "",
  );
};

const fileArbitrary: fc.Arbitrary<FileCase> = fc.oneof(
  fc.record({
    dir: fc.constantFrom(...DIRS, ...OPT_IN_DIRS),
    stem: fc.constantFrom(...STEMS),
    suffix: fc.constantFrom(...SUFFIXES),
    extension: fc.constantFrom(...EXTENSIONS),
    casing: fc.constantFrom(...CASINGS),
  }),
  fc.record({
    dir: fc.constantFrom(...DIRS, ...OPT_IN_DIRS),
    stem: fc.constantFrom("a.oracle", "a.contract", "a.e2e"),
    suffix: fc.constant(".test"),
    extension: fc.constantFrom(...SOURCE_EXTENSIONS),
    casing: fc.constantFrom(...CASINGS),
  }),
);

const queryArbitrary: fc.Arbitrary<Query> = fc.record({
  file: fileArbitrary,
  kind: fc.constantFrom(...WORKSPACE_KINDS),
  ui: fc.option(fc.constantFrom(...UI_PATHS), { nil: null }),
  parsers: fc.option(fc.boolean(), { nil: null }),
  drivers: fc.option(fc.boolean(), { nil: null }),
  reads: fc.option(fc.boolean(), { nil: null }),
  schemas: fc.option(fc.boolean(), { nil: null }),
  browser: fc.option(fc.boolean(), { nil: null }),
  e2e: fc.oneof(
    { weight: 3, arbitrary: fc.constant(null) },
    { weight: 1, arbitrary: fc.boolean() },
  ),
});

const MAX_QUERIES = 7000;

const file = (dir: string, stem: string, suffix: string, extension = "ts"): FileCase => ({
  dir,
  stem,
  suffix,
  extension,
  casing: "lower",
});

const HOOK: History = {
  queries: [
    {
      file: file("src", "a.oracle-x", ".test"),
      kind: "domain",
      ui: null,
      parsers: null,
      drivers: null,
      reads: null,
      schemas: null,
      browser: null,
      e2e: null,
    },
    {
      file: file("src", "a.oracle", ".test"),
      kind: "domain",
      ui: null,
      parsers: null,
      drivers: null,
      reads: null,
      schemas: null,
      browser: null,
      e2e: null,
    },
    {
      file: file("src/repo", "a.contract", ".test"),
      kind: "domain",
      ui: null,
      parsers: null,
      drivers: null,
      reads: null,
      schemas: null,
      browser: null,
      e2e: null,
    },
    {
      file: file("src/repository", "a.contract", ".test"),
      kind: "domain",
      ui: null,
      parsers: null,
      drivers: null,
      reads: null,
      schemas: null,
      browser: null,
      e2e: null,
    },
    {
      file: file("src", "a", ".testkit"),
      kind: "domain",
      ui: null,
      parsers: null,
      drivers: null,
      reads: null,
      schemas: null,
      browser: null,
      e2e: null,
    },
  ],
};

const UI_CHOICES: ReadonlyArray<ReadonlyArray<string> | null> = [null, ...UI_PATHS];

const BROWSER_ONLY: History = {
  queries: Array.map(UI_CHOICES, (ui): Query => ({
    file: file("src", "a", ".test"),
    kind: "ui",
    ui,
    parsers: null,
    drivers: null,
    reads: null,
    schemas: null,
    browser: true,
    e2e: null,
  })),
};

const EVERY_NAME: History = {
  queries: Array.flatMap(STEMS, (stem) =>
    Array.flatMap(SUFFIXES, (suffix) =>
      Array.map(EXTENSIONS, (extension, index): Query => ({
        file: { dir: "src", stem, suffix, extension, casing: CASINGS[index % 3] ?? "lower" },
        kind: "platform",
        ui: null,
        parsers: null,
        drivers: null,
        reads: null,
        schemas: null,
        browser: null,
        e2e: null,
      })),
    ),
  ),
};

const PLACEMENT_FILES: ReadonlyArray<readonly [string, string]> = [
  ["a.oracle", ".test"],
  ["a.contract", ".test"],
  ["a.e2e", ".test"],
  ["a", ".test"],
  ["a", ".testkit"],
];

const E2E_CHOICES: ReadonlyArray<boolean | null> = [null, false, true];

const EVERY_PLACEMENT: History = {
  queries: Array.flatMap(WORKSPACE_KINDS, (kind) =>
    Array.flatMap(UI_CHOICES, (ui) =>
      Array.flatMap(E2E_CHOICES, (e2e) =>
        Array.flatMap(DIRS, (dir) =>
          Array.map(PLACEMENT_FILES, ([stem, suffix]): Query => ({
            file: file(dir, stem, suffix),
            kind,
            ui,
            parsers: null,
            drivers: null,
            reads: null,
            schemas: null,
            browser: null,
            e2e,
          })),
        ),
      ),
    ),
  ),
};

const FLAG_CHOICES: ReadonlyArray<boolean | null> = [null, false, true];

const EVERY_BROWSER_PLACEMENT: History = {
  queries: Array.flatMap(WORKSPACE_KINDS, (kind) =>
    Array.flatMap(UI_CHOICES, (ui) =>
      Array.flatMap(FLAG_CHOICES, (browser) =>
        Array.flatMap(BROWSER_DIRS, (dir) =>
          Array.map(PLACEMENT_FILES, ([stem, suffix]): Query => ({
            file: file(dir, stem, suffix),
            kind,
            ui,
            parsers: null,
            drivers: null,
            reads: null,
            schemas: null,
            browser,
            e2e: null,
          })),
        ),
      ),
    ),
  ),
};

const EVERY_READ_AND_SCHEMA_PLACEMENT: History = {
  queries: Array.flatMap(WORKSPACE_KINDS, (kind) =>
    Array.flatMap(FLAG_CHOICES, (reads) =>
      Array.flatMap(FLAG_CHOICES, (schemas) =>
        Array.flatMap([...READ_DIRS, ...SCHEMA_DIRS, "src/http"], (dir) =>
          Array.map(PLACEMENT_FILES, ([stem, suffix]): Query => ({
            file: file(dir, stem, suffix),
            kind,
            ui: null,
            parsers: null,
            drivers: null,
            reads,
            schemas,
            browser: null,
            e2e: null,
          })),
        ),
      ),
    ),
  ),
};

const EVERY_VENDOR_PLACEMENT: History = {
  queries: Array.flatMap(WORKSPACE_KINDS, (kind) =>
    Array.flatMap(FLAG_CHOICES, (parsers) =>
      Array.flatMap(FLAG_CHOICES, (drivers) =>
        Array.flatMap([...PARSER_DIRS, ...DRIVER_DIRS, "src/http"], (dir) =>
          Array.map(PLACEMENT_FILES, ([stem, suffix]): Query => ({
            file: file(dir, stem, suffix),
            kind,
            ui: null,
            parsers,
            drivers,
            reads: null,
            schemas: null,
            browser: null,
            e2e: null,
          })),
        ),
      ),
    ),
  ),
};

const placementRecordOf = (query: Query): PlacementRecord => {
  const verdict = placementOf(query);
  return verdict.allowed === true
    ? { allowed: true, reason: null, detail: null }
    : {
        allowed: false,
        reason: verdict.reason,
        detail: Array.join(mentionsOf(query).needs, " "),
      };
};

const replaced =
  <A>(checkpoint: string, value: (plan: History) => A) =>
  (observations: ReadonlyArray<Observation>, plan: History): ReadonlyArray<Observation> =>
    Array.map(observations, (observation) =>
      observation.checkpoint === checkpoint ? { ...observation, value: value(plan) } : observation,
    );

oracleProperty({
  id: "test-kind-placement",
  owns: ["src/core/test-kinds.ts"],
  law: LAW,
  histories: {
    arbitrary: fc.record({
      queries: fc.array(queryArbitrary, { minLength: 1, maxLength: MAX_QUERIES }),
    }),
    runs: 100,
    fixedSeeds: [1],
    bases: 1,
    states: [
      G_ORACLE,
      G_CONTRACT,
      G_E2E,
      G_OTHER_WORD,
      G_PLAIN,
      G_SPEC,
      G_UNDERSCORE,
      G_TESTKIT,
      G_DECLARATION,
      G_FOREIGN,
      G_PRODUCTION,
      G_CASE,
      P_UNKINDED,
      P_E2E_HOME,
      P_E2E_FOREIGN,
      P_GENERIC,
      P_GENERIC_NO_KIND,
      P_E2E_OUTSIDE,
      P_ORACLE,
      P_ORACLE_SHELL,
      P_CONTRACT_NO_SERVER,
      P_CONTRACT_FREE,
      P_CONTRACT_SERVER,
      P_CONTRACT_OFF_SERVER,
      P_CONTRACT_ADAPTER,
      P_CONTRACT_OFF_ADAPTER,
      P_CONTRACT_LOOKALIKE,
      P_CONTRACT_SHARED,
      P_CONTRACT_PARSER,
      P_CONTRACT_NO_PARSERS,
      P_CONTRACT_DRIVER,
      P_CONTRACT_NO_DRIVERS,
      P_CONTRACT_READ,
      P_CONTRACT_NO_READS,
      P_CONTRACT_SCHEMA,
      P_CONTRACT_OFF_SCHEMA,
      P_UI_IGNORED,
      P_GENERIC_UI,
      P_CONTRACT_BROWSER,
      P_CONTRACT_BROWSER_ONLY,
      P_BAN_IGNORED,
    ],
    constructed: [
      {
        name: "an oracle-x test is generic beside a real oracle and an adapter contract",
        enters: [G_OTHER_WORD, G_ORACLE, G_CONTRACT, G_TESTKIT, P_GENERIC, P_ORACLE],
        build: (): History => HOOK,
      },
      {
        name: "a generic test in a ui workspace with the browser ban, with and without server paths",
        enters: [P_GENERIC, P_GENERIC_NO_KIND],
        build: (): History => BROWSER_ONLY,
      },
      {
        name: "every stem, suffix, extension, and casing",
        enters: [
          G_ORACLE,
          G_CONTRACT,
          G_E2E,
          G_OTHER_WORD,
          G_PLAIN,
          G_SPEC,
          G_UNDERSCORE,
          G_TESTKIT,
          G_DECLARATION,
          G_FOREIGN,
          G_PRODUCTION,
          G_CASE,
        ],
        build: (): History => EVERY_NAME,
      },
      {
        name: "every test kind in every workspace column and directory",
        enters: [
          P_UNKINDED,
          P_E2E_HOME,
          P_E2E_FOREIGN,
          P_GENERIC,
          P_E2E_OUTSIDE,
          P_ORACLE,
          P_ORACLE_SHELL,
          P_CONTRACT_FREE,
          P_CONTRACT_ADAPTER,
          P_CONTRACT_OFF_ADAPTER,
          P_CONTRACT_LOOKALIKE,
          P_CONTRACT_SHARED,
          P_UI_IGNORED,
          P_GENERIC_UI,
          P_CONTRACT_BROWSER,
          P_CONTRACT_BROWSER_ONLY,
        ],
        build: (): History => EVERY_PLACEMENT,
      },
      {
        name: "every test kind with the browser ban on, off, and unset",
        enters: [
          P_GENERIC_NO_KIND,
          P_GENERIC_UI,
          P_CONTRACT_NO_SERVER,
          P_CONTRACT_SERVER,
          P_CONTRACT_OFF_SERVER,
          P_CONTRACT_BROWSER,
          P_CONTRACT_BROWSER_ONLY,
          P_BAN_IGNORED,
        ],
        build: (): History => EVERY_BROWSER_PLACEMENT,
      },
      {
        name: "every test kind under src/parsers and src/drivers, with each on, off, and unset",
        enters: [
          P_CONTRACT_PARSER,
          P_CONTRACT_NO_PARSERS,
          P_CONTRACT_DRIVER,
          P_CONTRACT_NO_DRIVERS,
          P_CONTRACT_ADAPTER,
          P_CONTRACT_LOOKALIKE,
        ],
        build: (): History => EVERY_VENDOR_PLACEMENT,
      },
      {
        name: "every test kind under src/reads and src/schemas, with each on, off, and unset",
        enters: [
          P_CONTRACT_READ,
          P_CONTRACT_NO_READS,
          P_CONTRACT_SCHEMA,
          P_CONTRACT_OFF_SCHEMA,
          P_CONTRACT_SHARED,
          P_CONTRACT_ADAPTER,
          P_CONTRACT_LOOKALIKE,
        ],
        build: (): History => EVERY_READ_AND_SCHEMA_PLACEMENT,
      },
    ],
  },
  model: (history): Expected => {
    const grammars = Array.map(history.queries, (query) => grammarOf(pathOf(query.file)));
    return {
      kinds: Array.map(grammars, (grammar) => grammar.kind),
      flags: Array.map(grammars, flagsOf),
      globs: Array.map(grammars, globVerdictsOf),
      placements: Array.map(history.queries, placementOf),
      mentions: Array.map(history.queries, mentionsOf),
    };
  },
  driver: (history, observe) => {
    if (testKinds === "threw") {
      observe("kinds", "threw");
      observe("flags", "threw");
      observe("globs", "threw");
      observe("placements", "threw");
      return;
    }
    const {
      CONTRACT_FILES_GLOB,
      E2E_FILES_GLOB,
      evaluateTestPlacement,
      isContractFile,
      isDeclarationFile,
      isE2eFile,
      isOracleFile,
      isProductionFile,
      isSourceFile,
      isTestFile,
      isTestkitFile,
      isTestSupportFile,
      ORACLE_FILES_GLOB,
      TEST_FILES_GLOB,
      TESTKIT_FILES_GLOB,
      testKindOf,
    } = testKinds;
    const globs = [
      TEST_FILES_GLOB,
      ORACLE_FILES_GLOB,
      CONTRACT_FILES_GLOB,
      E2E_FILES_GLOB,
      TESTKIT_FILES_GLOB,
    ];
    const paths = Array.map(history.queries, (query) => pathOf(query.file));
    observe(
      "kinds",
      Array.map(paths, (path) => attempt(() => testKindOf(path) ?? null)),
    );
    observe(
      "flags",
      Array.map(paths, (path) =>
        attempt(() => [
          isTestFile(path),
          isOracleFile(path),
          isContractFile(path),
          isE2eFile(path),
          isTestkitFile(path),
          isTestSupportFile(path),
          isDeclarationFile(path),
          isSourceFile(path),
          isProductionFile(path),
        ]),
      ),
    );
    const matchers = attempt(() => Array.map(globs, globMatches));
    observe(
      "globs",
      Array.map(paths, (path) =>
        matchers === "threw" ? "threw" : Array.map(matchers, (matches) => matches(path)),
      ),
    );
    observe(
      "placements",
      Array.map(history.queries, (query) =>
        attempt(() => recordOf(evaluateTestPlacement(inputOf(query)))),
      ),
    );
  },
  check: (_history, observations, expected) =>
    differs("kinds", "test kinds", observed(observations, "kinds")?.value, expected.kinds) ??
    differs("flags", "test kinds", observed(observations, "flags")?.value, expected.flags) ??
    differs("globs", "file globs", observed(observations, "globs")?.value, expected.globs) ??
    differs(
      "placements",
      "placement",
      verdictsOf(observed(observations, "placements")?.value, expected),
      expected.placements,
    ) ??
    pass,
  reached: (history) => Array.flatMap(history.queries, statesOf),
  calibrations: [
    {
      name: "allowing contract tests under src/parsers and src/drivers in every domain and vendor fails",
      law: "placement",
      history: {
        constructed:
          "every test kind under src/parsers and src/drivers, with each on, off, and unset",
      },
      corrupt: replaced("placements", (plan) =>
        Array.map(plan.queries, (query) => {
          const verdict = placementOf(query);
          const path = pathOf(query.file);
          return verdict.allowed === true ||
            within("src/parsers", path) ||
            within("src/drivers", path)
            ? { allowed: true, reason: null, detail: null }
            : {
                allowed: false,
                reason: verdict.reason,
                detail: Array.join(mentionsOf(query).needs, " "),
              };
        }),
      ),
    },
    {
      name: "reading an oracle-x test as an oracle file fails",
      law: "test kinds",
      history: {
        constructed: "an oracle-x test is generic beside a real oracle and an adapter contract",
      },
      corrupt: replaced("kinds", (plan) =>
        Array.map(plan.queries, (query) => {
          const kind = grammarOf(pathOf(query.file)).kind;
          return kind === "generic" ? "oracle" : kind;
        }),
      ),
    },
    {
      name: "a test glob that misses upper-case names fails",
      law: "file globs",
      history: { constructed: "every stem, suffix, extension, and casing" },
      corrupt: replaced("globs", (plan) =>
        Array.map(plan.queries, (query) =>
          query.file.casing === "lower"
            ? globVerdictsOf(grammarOf(pathOf(query.file)))
            : [false, false, false, false, false],
        ),
      ),
    },
    {
      name: "allowing a contract test in a lookalike adapter directory fails",
      law: "placement",
      history: {
        constructed: "an oracle-x test is generic beside a real oracle and an adapter contract",
      },
      corrupt: replaced("placements", (plan) =>
        Array.map(plan.queries, (query) => {
          const path = pathOf(query.file);
          return grammarOf(path).kind === "generic"
            ? {
                allowed: false,
                reason: "generic-name",
                detail: Array.join(mentionsOf(query).needs, " "),
              }
            : { allowed: true, reason: null, detail: null };
        }),
      ),
    },
    {
      name: "suggesting a contract test in a ui workspace without server paths fails",
      law: "placement",
      history: {
        constructed:
          "a generic test in a ui workspace with the browser ban, with and without server paths",
      },
      corrupt: replaced("placements", (plan) =>
        Array.map(plan.queries, (query) => ({
          allowed: false,
          reason: "generic-name",
          detail: `${Array.join(mentionsOf(query).needs, " ")} <name>.contract.test.<ext>`,
        })),
      ),
    },
    {
      name: "allowing a contract test in a browser file while the ban is on fails",
      law: "placement",
      history: { constructed: "every test kind with the browser ban on, off, and unset" },
      corrupt: replaced("placements", (plan) =>
        Array.map(plan.queries, (query) =>
          placementRecordOf(query.kind === "ui" ? { ...query, browser: null } : query),
        ),
      ),
    },
    {
      name: "refusing a contract test in a browser file while the ban is off fails",
      law: "placement",
      history: { constructed: "every test kind with the browser ban on, off, and unset" },
      corrupt: replaced("placements", (plan) =>
        Array.map(plan.queries, (query) =>
          placementRecordOf(query.kind === "ui" ? { ...query, browser: true } : query),
        ),
      ),
    },
    {
      name: "a contract refusal that leaves out the adapter paths fails",
      law: "placement",
      history: {
        constructed: "an oracle-x test is generic beside a real oracle and an adapter contract",
      },
      corrupt: replaced("placements", (plan) =>
        Array.map(plan.queries, (query) => {
          const path = pathOf(query.file);
          const verdict = placementOf(query);
          return verdict.allowed === true
            ? { allowed: true, reason: null, detail: null }
            : { allowed: false, reason: verdict.reason, detail: path };
        }),
      ),
    },
  ],
});
