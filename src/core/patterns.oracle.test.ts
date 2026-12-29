import { Array, Option, Record, String } from "effect";
import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { exportTargets, matchModulePattern, matchPackagePattern } from "./patterns.ts";

const LAW = {
  statement: Array.join(
    [
      "A package pattern matches a specifier exactly when it matches the specifier's package name.",
      "- A star matches any run of characters except a slash.",
      "- Every other character matches itself.",
      "A module pattern matches a specifier, or a prefix of it that ends before a slash.",
      "- So @a/b/* matches @a/b/c/d but not @a/b.",
      "Relative and absolute specifiers match no pattern.",
      "An export lookup returns the targets of the exact key.",
      "- Without that key, it returns the targets of every single-star key that brackets the subpath.",
      "- The bracketed middle replaces the star in those targets.",
      "- Without an exports map, the root returns the main file, else index.",
      "- Any other subpath then returns itself.",
    ],
    "\n",
  ),
  authority:
    "Starship M2 blueprint, section 1.3 (package patterns for custom rule deny lists and externalImports bans, and exportTargets shared by lint resolution and dead-code entries); Starship M3 blueprint, sections 4 and 6 (module patterns with subpaths, such as @umpulse/db/schema/* and @umpulse/testing/postgres, for Starship.e2e allowImports and Starship.oracle contractBoundaries).",
  limits:
    "Patterns and specifiers come from a fixed vocabulary of package names, scope globs, node: and bun: modules, relative and absolute paths, and names with . + ? characters; exports maps hold up to five keys from a fixed pool with exact, single-*, and two-* keys.",
} satisfies OracleLaw;

const PATTERNS = [
  "react",
  "react-dom",
  "@tanstack/*",
  "@tanstack*",
  "@vitest/expect",
  "*",
  "*-dom",
  "*/*",
  "node:*",
  "node:fs",
  "bun:test",
  "lodash.merge",
  "a+b",
  "a?b",
  "@acme/db/schema/*",
  "@acme/db/runtime",
  "react/*",
  "@tanstack/*/devtools",
  "node:fs/promises",
];

const SPECIFIERS = [
  "react",
  "react/jsx-runtime",
  "react-dom/client",
  "@tanstack/react-query",
  "@tanstack/react-query/devtools",
  "@tanstack",
  "@vitest/expect",
  "@vitest/expect/sub",
  "node:fs",
  "node:fs/promises",
  "fs",
  "bun:test",
  "bun:sqlite",
  "lodash.merge",
  "lodashxmerge",
  "a+b",
  "aab",
  "a?b",
  "axb",
  "./local",
  "../up/x",
  "/abs/path",
  "@acme/db/schema",
  "@acme/db/schema/accounts",
  "@acme/db/schema/accounts/sub",
  "@acme/db/schemax/accounts",
  "@acme/db/runtime",
  "@acme/db/runtimes",
];

const EXPORT_KEYS = [".", "./a", "./a/*", "./*.js", "./x*x", "./feat/*", "./*/*"];

const TARGETS = ["./src/index.ts", "./src/*.ts", "./dist/*/*.js", "./lib/a.ts"];

const SUBPATHS = ["", "/a", "/a/b", "/x.js", "/.js", "/xx", "/x", "/feat/y", "/q/*", "/a.", "/z"];

type MatchQuery = {
  readonly pattern: string;
  readonly specifier: string;
};

type ExportsQuery = {
  readonly entries: ReadonlyArray<readonly [string, ReadonlyArray<string>]>;
  readonly main: string | null;
  readonly subpaths: ReadonlyArray<string>;
};

type SpecifierHistory = {
  readonly matches: ReadonlyArray<MatchQuery>;
  readonly exports: ExportsQuery;
};

type Expected = {
  readonly matches: ReadonlyArray<boolean>;
  readonly modules: ReadonlyArray<boolean>;
  readonly targets: ReadonlyArray<ReadonlyArray<string>>;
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

const referenceName = (specifier: string): string =>
  /^(?:@[^/]*\/)?[^/]*/.exec(specifier)?.[0] ?? "";

const wildcard = (pattern: string, name: string): boolean => {
  if (pattern === "") {
    return name === "";
  }
  const head = Option.getOrUndefined(String.charAt(0)(pattern));
  return head === "*"
    ? wildcard(String.slice(1)(pattern), name) ||
        (name !== "" &&
          Option.getOrUndefined(String.charAt(0)(name)) !== "/" &&
          wildcard(pattern, String.slice(1)(name)))
    : name !== "" &&
        Option.getOrUndefined(String.charAt(0)(name)) === head &&
        wildcard(String.slice(1)(pattern), String.slice(1)(name));
};

const isPath = (specifier: string): boolean => /^[./]/.test(specifier);

const referenceMatch = (query: MatchQuery): boolean =>
  !isPath(query.specifier) && wildcard(query.pattern, referenceName(query.specifier));

const slashPrefixes = (specifier: string): ReadonlyArray<string> => {
  const parts = String.split(specifier, "/");
  return Array.map(parts.slice(1), (_part, index) => Array.join(parts.slice(0, index + 1), "/"));
};

const referenceModuleMatch = (query: MatchQuery): boolean =>
  !isPath(query.specifier) &&
  Array.some([query.specifier, ...slashPrefixes(query.specifier)], (prefix) =>
    wildcard(query.pattern, prefix),
  );

const escaped = (text: string): string =>
  String.replaceAll(/[.*+?^${}()|[\]\\]/g, globalThis.String.raw`\$&`)(text);

const referenceTargets = (query: ExportsQuery, subpath: string): ReadonlyArray<string> => {
  if (query.entries.length === 0) {
    return [subpath === "" ? (query.main ?? "index") : String.slice(1)(subpath)];
  }
  const key = subpath === "" ? "." : `.${subpath}`;
  const exact = Option.getOrUndefined(
    Array.findFirst(query.entries, ([candidate]) => candidate === key),
  );
  if (exact !== undefined) {
    return exact[1];
  }
  return Array.flatMap(query.entries, ([pattern, targets]) => {
    const parts = String.split(pattern, "*");
    const [prefix, suffix] = parts;
    if (parts.length !== 2 || prefix === undefined || suffix === undefined) {
      return [];
    }
    const middle = new RegExp(`^${escaped(prefix)}(.*)${escaped(suffix)}$`).exec(key)?.[1];
    return middle === undefined
      ? []
      : Array.map(targets, (target) => Array.join(String.split(target, "*"), middle));
  });
};

const exportsRecord = (query: ExportsQuery): Readonly<Record<string, ReadonlyArray<string>>> =>
  Record.fromEntries(query.entries);

const STATE_SCOPE_GLOB = "scope-glob-matches-scoped-package";
const STATE_STAR_STOPS = "star-stops-at-slash";
const STATE_SCHEME_SUBMODULE = "scheme-pattern-matches-submodule";
const STATE_SCHEME_BARE = "scheme-pattern-rejects-bare-builtin";
const STATE_PATH_REJECTED = "relative-or-absolute-specifier-rejected";
const STATE_LITERAL = "literal-character-matches-only-itself";
const STATE_MODULE_SUBPATH = "module-pattern-matches-deeper-subpath";
const STATE_MODULE_SHORTER = "module-pattern-rejects-shorter-specifier";
const STATE_MODULE_BOUNDARY = "module-prefix-ends-only-before-slash";
const STATE_MODULE_WIDER = "module-match-where-package-match-fails";
const STATE_EXACT = "exports-exact-key";
const STATE_STAR_KEY = "exports-star-key";
const STATE_EMPTY_MIDDLE = "exports-star-key-with-empty-middle";
const STATE_TWO_STARS = "exports-two-star-key-ignored";
const STATE_NO_KEY = "exports-match-no-key";
const STATE_ROOT_MAIN = "no-exports-root-main";
const STATE_ROOT_INDEX = "no-exports-root-index";
const STATE_SUBPATH = "no-exports-subpath";

const matchStates = (query: MatchQuery): ReadonlyArray<string> => {
  const name = referenceName(query.specifier);
  const verdict = referenceMatch(query);
  return Array.filter(
    [
      verdict && String.endsWith("/*")(query.pattern) && String.startsWith("@")(query.specifier)
        ? STATE_SCOPE_GLOB
        : "",
      !verdict &&
      String.includes("*")(query.pattern) &&
      String.includes("/")(name) &&
      !String.includes("/")(query.pattern)
        ? STATE_STAR_STOPS
        : "",
      verdict && String.includes(":")(query.pattern) && name !== query.specifier
        ? STATE_SCHEME_SUBMODULE
        : "",
      !verdict &&
      String.includes(":")(query.pattern) &&
      String.endsWith(`:${query.specifier}`)(query.pattern)
        ? STATE_SCHEME_BARE
        : "",
      isPath(query.specifier) && query.pattern === "*" ? STATE_PATH_REJECTED : "",
      !verdict && /[.+?]/.test(query.pattern) && name.length === query.pattern.length
        ? STATE_LITERAL
        : "",
    ],
    (state) => state !== "",
  );
};

const moduleStates = (query: MatchQuery): ReadonlyArray<string> => {
  const verdict = referenceModuleMatch(query);
  const subpathPattern =
    String.split(query.pattern, "/").length > (String.startsWith("@")(query.pattern) ? 2 : 1);
  return Array.filter(
    [
      verdict && subpathPattern && !wildcard(query.pattern, query.specifier)
        ? STATE_MODULE_SUBPATH
        : "",
      !verdict &&
      subpathPattern &&
      !isPath(query.specifier) &&
      String.startsWith(`${query.specifier}/`)(query.pattern)
        ? STATE_MODULE_SHORTER
        : "",
      !verdict &&
      !isPath(query.specifier) &&
      !String.includes("*")(query.pattern) &&
      String.startsWith(query.pattern)(query.specifier)
        ? STATE_MODULE_BOUNDARY
        : "",
      verdict && !referenceMatch(query) ? STATE_MODULE_WIDER : "",
    ],
    (state) => state !== "",
  );
};

const exportsStates = (query: ExportsQuery): ReadonlyArray<string> =>
  Array.flatMap(query.subpaths, (subpath) => {
    if (query.entries.length === 0) {
      return [
        subpath !== "" ? STATE_SUBPATH : query.main === null ? STATE_ROOT_INDEX : STATE_ROOT_MAIN,
      ];
    }
    const key = subpath === "" ? "." : `.${subpath}`;
    if (Array.some(query.entries, ([candidate]) => candidate === key)) {
      return [STATE_EXACT];
    }
    const targets = referenceTargets(query, subpath);
    const starred = Array.filter(
      query.entries,
      ([pattern]) => String.split(pattern, "*").length === 2,
    );
    const twoStars = Array.some(
      query.entries,
      ([pattern]) =>
        String.split(pattern, "*").length > 2 &&
        String.startsWith(
          String.slice(
            0,
            Option.getOrElse(String.indexOf("*")(pattern), () => -1),
          )(pattern),
        )(key) &&
        String.endsWith(
          String.slice(Option.getOrElse(String.lastIndexOf("*")(pattern), () => -1))(pattern),
        )(key),
    );
    const empty = Array.some(starred, ([pattern]) => {
      const [prefix = "", suffix = ""] = String.split(pattern, "*");
      return key === `${prefix}${suffix}`;
    });
    return Array.filter(
      [
        targets.length > 0 ? STATE_STAR_KEY : STATE_NO_KEY,
        empty ? STATE_EMPTY_MIDDLE : "",
        twoStars ? STATE_TWO_STARS : "",
      ],
      (state) => state !== "",
    );
  });

const matchArbitrary: fc.Arbitrary<MatchQuery> = fc.record({
  pattern: fc.constantFrom(...PATTERNS),
  specifier: fc.constantFrom(...SPECIFIERS),
});

const exportsArbitrary: fc.Arbitrary<ExportsQuery> = fc.record({
  entries: fc.uniqueArray(
    fc.tuple(
      fc.constantFrom(...EXPORT_KEYS),
      fc.uniqueArray(fc.constantFrom(...TARGETS), { minLength: 1, maxLength: 2 }),
    ),
    { maxLength: 5, selector: ([key]) => key },
  ),
  main: fc.option(fc.constantFrom("./main.ts", "lib/entry.js"), { nil: null }),
  subpaths: fc.array(fc.constantFrom(...SUBPATHS), { minLength: 1, maxLength: 8 }),
});

const SHOWCASE_MATCHES: ReadonlyArray<MatchQuery> = [
  { pattern: "@tanstack/*", specifier: "@tanstack/react-query/devtools" },
  { pattern: "@tanstack*", specifier: "@tanstack/react-query" },
  { pattern: "node:fs", specifier: "node:fs/promises" },
  { pattern: "node:fs", specifier: "fs" },
  { pattern: "*", specifier: "./local" },
  { pattern: "*", specifier: "/abs/path" },
  { pattern: "lodash.merge", specifier: "lodashxmerge" },
  { pattern: "a+b", specifier: "aab" },
  { pattern: "a?b", specifier: "axb" },
  { pattern: "a?b", specifier: "a?b" },
  { pattern: "*/*", specifier: "@vitest/expect/sub" },
  { pattern: "@acme/db/schema/*", specifier: "@acme/db/schema/accounts/sub" },
  { pattern: "@acme/db/schema/*", specifier: "@acme/db/schema" },
  { pattern: "@acme/db/runtime", specifier: "@acme/db/runtimes" },
  { pattern: "react", specifier: "react-dom/client" },
  { pattern: "*", specifier: "@vitest/expect" },
  { pattern: "react/*", specifier: "react/jsx-runtime" },
  { pattern: "node:fs/promises", specifier: "node:fs" },
];

oracleProperty({
  id: "module-specifiers",
  owns: ["src/core/patterns.ts"],
  law: LAW,
  histories: {
    arbitrary: fc.record({
      matches: fc.array(matchArbitrary, { minLength: 1, maxLength: 20 }),
      exports: exportsArbitrary,
    }),
    runs: 200,
    fixedSeeds: [1],
    states: [
      STATE_SCOPE_GLOB,
      STATE_STAR_STOPS,
      STATE_SCHEME_SUBMODULE,
      STATE_SCHEME_BARE,
      STATE_PATH_REJECTED,
      STATE_LITERAL,
      STATE_MODULE_SUBPATH,
      STATE_MODULE_SHORTER,
      STATE_MODULE_BOUNDARY,
      STATE_MODULE_WIDER,
      STATE_EXACT,
      STATE_STAR_KEY,
      STATE_EMPTY_MIDDLE,
      STATE_TWO_STARS,
      STATE_NO_KEY,
      STATE_ROOT_MAIN,
      STATE_ROOT_INDEX,
      STATE_SUBPATH,
    ],
    constructed: [
      {
        name: "every pattern verdict and every keyed export lookup",
        enters: [
          STATE_SCOPE_GLOB,
          STATE_STAR_STOPS,
          STATE_SCHEME_SUBMODULE,
          STATE_SCHEME_BARE,
          STATE_PATH_REJECTED,
          STATE_LITERAL,
          STATE_MODULE_SUBPATH,
          STATE_MODULE_SHORTER,
          STATE_MODULE_BOUNDARY,
          STATE_MODULE_WIDER,
          STATE_EXACT,
          STATE_STAR_KEY,
          STATE_EMPTY_MIDDLE,
          STATE_TWO_STARS,
          STATE_NO_KEY,
        ],
        build: () => ({
          matches: SHOWCASE_MATCHES,
          exports: {
            entries: [
              [".", ["./src/index.ts"]],
              ["./*.js", ["./src/*.ts"]],
              ["./*/*", ["./dist/*/*.js"]],
              ["./feat/*", ["./dist/*/*.js", "./lib/a.ts"]],
              ["./x*x", ["./src/*.ts"]],
            ],
            main: null,
            subpaths: ["", "/x.js", "/.js", "/q/*", "/feat/y", "/z", "/x", "/a."],
          },
        }),
      },
      {
        name: "a package without exports resolves main, index, and subpaths",
        enters: [STATE_ROOT_MAIN, STATE_SUBPATH],
        build: (generated: SpecifierHistory): SpecifierHistory => ({
          matches: generated.matches,
          exports: { entries: [], main: "./main.ts", subpaths: ["", "/a/b"] },
        }),
      },
      {
        name: "a package without exports or main resolves index",
        enters: [STATE_ROOT_INDEX],
        build: (generated: SpecifierHistory): SpecifierHistory => ({
          matches: generated.matches,
          exports: { entries: [], main: null, subpaths: [""] },
        }),
      },
    ],
  },
  model: (history): Expected => ({
    matches: Array.map(history.matches, referenceMatch),
    modules: Array.map(history.matches, referenceModuleMatch),
    targets: Array.map(history.exports.subpaths, (subpath) =>
      referenceTargets(history.exports, subpath),
    ),
  }),
  driver: (history, observe) => {
    observe(
      "matches",
      Array.map(history.matches, (query) =>
        attempt(() => matchPackagePattern(query.pattern, query.specifier)),
      ),
    );
    observe(
      "modules",
      Array.map(history.matches, (query) =>
        attempt(() => matchModulePattern(query.pattern, query.specifier)),
      ),
    );
    const exports = exportsRecord(history.exports);
    const main = history.exports.main ?? undefined;
    observe(
      "targets",
      Array.map(history.exports.subpaths, (subpath) =>
        attempt(() => exportTargets(exports, main, subpath)),
      ),
    );
  },
  check: (_history, observations, expected) =>
    differs(
      "matches",
      "pattern verdicts",
      observed(observations, "matches")?.value,
      expected.matches,
    ) ??
    differs(
      "modules",
      "module pattern verdicts",
      observed(observations, "modules")?.value,
      expected.modules,
    ) ??
    differs(
      "targets",
      "export targets",
      observed(observations, "targets")?.value,
      expected.targets,
    ) ??
    pass,
  reached: (history) => [
    ...Array.flatMap(history.matches, matchStates),
    ...Array.flatMap(history.matches, moduleStates),
    ...exportsStates(history.exports),
  ],
  calibrations: [
    {
      name: "letting a star cross the scope slash fails",
      law: "pattern verdicts",
      history: { constructed: "every pattern verdict and every keyed export lookup" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "matches"
            ? { ...observation, value: Array.map(SHOWCASE_MATCHES, () => true) }
            : observation,
        ),
    },
    {
      name: "matching a module pattern against the package name only fails",
      law: "module pattern verdicts",
      history: { constructed: "every pattern verdict and every keyed export lookup" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "modules"
            ? { ...observation, value: Array.map(SHOWCASE_MATCHES, referenceMatch) }
            : observation,
        ),
    },
    {
      name: "keeping the star in a matched target fails",
      law: "export targets",
      history: { constructed: "every pattern verdict and every keyed export lookup" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "targets"
            ? { ...observation, value: [["./src/index.ts"], ["./src/*.ts"]] }
            : observation,
        ),
    },
  ],
});
