import { Array, Order, Record } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import {
  clearScopeCache,
  EFFECT_PLUGIN_NAME,
  EFFECT_RULE_META,
  EFFECT_RULES,
  effectPlugin,
} from "./index.ts";
import type { AstNode } from "./plugin.ts";

const id = (name: string): AstNode => ({ type: "Identifier", name });

const literal = (value: string): AstNode => ({ type: "Literal", value });

const member = (object: string, property: string): AstNode => ({
  type: "MemberExpression",
  object: id(object),
  property: id(property),
  computed: false,
});

const chain = (root: string, ...properties: ReadonlyArray<string>): AstNode =>
  Array.reduce(properties, id(root), (object, property) => ({
    type: "MemberExpression",
    object,
    property: id(property),
    computed: false,
  }));

const newDate = (...args: ReadonlyArray<AstNode>): AstNode => ({
  type: "NewExpression",
  callee: id("Date"),
  arguments: args,
});

const call = (object: string, property: string): AstNode => ({
  type: "CallExpression",
  callee: member(object, property),
  arguments: [],
});

const named = (name: string, importKind = "value"): AstNode => ({
  type: "ImportSpecifier",
  imported: id(name),
  local: id(name),
  importKind,
});

const importOf = (
  source: string,
  specifiers: ReadonlyArray<AstNode>,
  importKind = "value",
): AstNode => ({ type: "ImportDeclaration", source: literal(source), specifiers, importKind });

type Visit = readonly [string, AstNode];

const callOf = (callee: AstNode, ...args: ReadonlyArray<AstNode>): AstNode => ({
  type: "CallExpression",
  callee,
  arguments: args,
});

type ServiceOptions = {
  readonly shape: boolean;
  readonly members?: ReadonlyArray<AstNode>;
  readonly type?: string;
  readonly module?: string;
};

const serviceClass = (name: string, options: ServiceOptions): AstNode => ({
  type: options.type ?? "ClassDeclaration",
  id: id(name),
  superClass: callOf(
    {
      type: "CallExpression",
      callee: member(options.module ?? "Context", "Service"),
      typeArguments: {
        type: "TSTypeParameterInstantiation",
        params: [
          { type: "TSTypeReference", typeName: id(name) },
          ...(options.shape ? [{ type: "TSTypeLiteral" }] : []),
        ],
      },
      arguments: [],
    },
    literal(`app/${name}`),
  ),
  body: { type: "ClassBody", body: options.members ?? [] },
});

const staticProperty = (key: string, value: AstNode, isStatic = true): AstNode => ({
  type: "PropertyDefinition",
  key: id(key),
  value,
  static: isStatic,
  computed: false,
});

const layerOf = (method: string): AstNode =>
  callOf(member("Layer", method), id("Self"), id("make"));

function runRule(
  rule: string,
  filename: string,
  options: ReadonlyArray<unknown>,
  visits: ReadonlyArray<Visit>,
): ReadonlyArray<string> {
  const messages: Array<string> = [];
  const listeners =
    effectPlugin.rules[rule]?.create({
      filename,
      options,
      report: (descriptor) => {
        messages.push(descriptor.message);
      },
    }) ?? {};
  for (const [type, node] of visits) {
    listeners[type]?.(node);
  }
  return messages;
}

const ROOT = "/repo";

const WORKSPACES = [
  { name: "@example/orders", dir: "packages/orders", kind: "domain" },
  { name: "@example/model", dir: "packages/model", kind: "shared" },
  { name: "@example/stripe", dir: "packages/stripe", kind: "vendor" },
  { name: "@example/ledger", dir: "packages/ledger", kind: "vendor", db: "ledger" },
  { name: "@example/db", dir: "packages/db", kind: "platform" },
  { name: "@example/host", dir: "packages/host", kind: "platform" },
  { name: "@example/api", dir: "apps/api", kind: "service" },
  { name: "@example/tools", dir: "tooling/tools", kind: "tooling" },
];

type ScopeExtra = {
  readonly hosts?: ReadonlyArray<string>;
  readonly deterministicKinds?: ReadonlyArray<string>;
};

const scoped = (extra: ScopeExtra = {}): ReadonlyArray<unknown> => [
  { root: ROOT, workspaces: WORKSPACES, ...extra },
];

const at = (dir: string, file: string): string => join(ROOT, dir, file);

const RUNTIME_CALLS: ReadonlyArray<Visit> = [
  ["CallExpression", call("Effect", "runPromise")],
  ["CallExpression", call("Effect", "runSyncExitWith")],
  ["CallExpression", call("ManagedRuntime", "make")],
  ["CallExpression", call("HttpRouter", "toWebHandler")],
  ["CallExpression", call("HttpEffect", "toWebHandler")],
  ["CallExpression", call("HttpEffect", "toWebHandlerLayerWith")],
  ["CallExpression", call("Effect", "succeed")],
  ["CallExpression", call("HttpRouter", "add")],
];

afterEach(() => {
  clearScopeCache();
});

const IGNORE_IMPORT = 'import { ErrorReporter, Schema } from "effect";';

const httpError = (name: string, body: string, options = "{ httpApiStatus: 404 }"): string =>
  `export class ${name} extends Schema.TaggedError<${name}>()("${name}", {}, ${options}) {${body}}`;

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function astStatements(program: { readonly body: ReadonlyArray<unknown> }): ReadonlyArray<AstNode> {
  return Array.filter(
    Array.map(program.body, (statement) =>
      typeof statement === "object" &&
      statement !== null &&
      "declaration" in statement &&
      statement.declaration !== null
        ? statement.declaration
        : statement,
    ),
    isNode,
  );
}

function unignored(source: ReadonlyArray<string>, file = "src/api.ts"): ReadonlyArray<string> {
  const parsed = parseSync(file, Array.join(source, "\n"), { preserveParens: false });
  expect(parsed.errors).toEqual([]);
  return Array.map(
    runRule(
      "http-api-error-reporter-ignore",
      at("packages/wire", file),
      [],
      Array.map(astStatements(parsed.program), (node): Visit => [node.type, node]),
    ),
    (message) => /`(\w+)` declares/.exec(message)?.[1] ?? message,
  );
}

describe("@stacbuild/starship/effect", () => {
  test("EFFECT_RULES and EFFECT_RULE_META cover exactly the rules the plugin defines", () => {
    const pluginRules = Array.sort(
      Array.map(Record.keys(effectPlugin.rules), (name) => `${EFFECT_PLUGIN_NAME}/${name}`),
      Order.String,
    );
    const effectRuleKeys: ReadonlyArray<string> = Record.keys(EFFECT_RULES);
    const effectMetaKeys: ReadonlyArray<string> = Record.keys(EFFECT_RULE_META);
    expect(Array.sort(effectRuleKeys, Order.String)).toEqual(pluginRules);
    expect(Array.sort(effectMetaKeys, Order.String)).toEqual(pluginRules);
    for (const [id, meta] of Record.toEntries(EFFECT_RULE_META)) {
      expect(meta.id).toBe(id);
    }
    expect(EFFECT_RULES["starship-effect/no-vendor-transport"]).toBe("error");
    expect(EFFECT_RULES["starship-effect/prefer-inferred-service"]).toBe("error");
    expect(EFFECT_RULES["starship-effect/no-error-in-success-channel"]).toBe("error");
    expect(EFFECT_RULES["starship-effect/one-http-api-group"]).toBe("error");
    expect(EFFECT_RULES["starship-effect/http-api-error-reporter-ignore"]).toBe("error");
  });

  test("no-effect-run refuses runtimes and web handler builders outside services, ui packages, tooling, hosts, and tests", () => {
    for (const dir of ["packages/orders", "packages/model", "packages/stripe", "packages/db"]) {
      expect(
        runRule("no-effect-run", at(dir, "src/run.ts"), scoped(), RUNTIME_CALLS),
        dir,
      ).toHaveLength(6);
    }
    for (const dir of ["apps/api", "tooling/tools"]) {
      expect(runRule("no-effect-run", at(dir, "src/run.ts"), scoped(), RUNTIME_CALLS), dir).toEqual(
        [],
      );
    }
    const hosts = scoped({ hosts: ["@example/host"] });
    expect(runRule("no-effect-run", at("packages/host", "run.ts"), hosts, RUNTIME_CALLS)).toEqual(
      [],
    );
    expect(
      runRule("no-effect-run", at("packages/db", "run.ts"), hosts, RUNTIME_CALLS),
    ).toHaveLength(6);
    expect(
      runRule("no-effect-run", at("packages/orders", "run.test.ts"), scoped(), RUNTIME_CALLS),
    ).toEqual([]);
    expect(
      runRule("no-effect-run", at("packages/unknown", "run.ts"), scoped(), RUNTIME_CALLS),
    ).toEqual([]);
    expect(
      runRule("no-effect-run", "/elsewhere/packages/orders/run.ts", scoped(), RUNTIME_CALLS),
    ).toEqual([]);
    expect(runRule("no-effect-run", at("packages/orders", "run.ts"), [], RUNTIME_CALLS)).toEqual(
      [],
    );
    const [message] = runRule(
      "no-effect-run",
      at("packages/orders", "run.ts"),
      scoped(),
      RUNTIME_CALLS,
    );
    expect(message).toContain("@example/orders (domain) must not call `Effect.runPromise`.");
    expect(message).toContain("[safe] Return the Effect and let the service or ui package run it.");
    expect(message).toContain("(run `starship explain starship-effect/no-effect-run`)");
  });

  test("no-ambient-time-or-random covers the deterministic kinds, every vendor, and every platform outside the effect pack's hosts", () => {
    const visits: ReadonlyArray<Visit> = [
      ["NewExpression", newDate()],
      ["MemberExpression", member("Date", "now")],
      ["MemberExpression", member("Math", "random")],
      ["MemberExpression", member("Clock", "currentTimeMillis")],
    ];
    const ambient = (dir: string, options: ReadonlyArray<unknown>): ReadonlyArray<string> =>
      runRule("no-ambient-time-or-random", at(dir, "src/clock.ts"), options, visits);
    const hosted = scoped({ hosts: ["@example/host"] });
    for (const dir of [
      "packages/orders",
      "packages/model",
      "packages/stripe",
      "packages/ledger",
      "packages/db",
    ]) {
      expect(ambient(dir, hosted), dir).toHaveLength(3);
    }
    for (const dir of ["packages/host", "apps/api", "tooling/tools"]) {
      expect(ambient(dir, hosted), dir).toEqual([]);
    }
    expect(ambient("packages/host", scoped())).toHaveLength(3);

    const narrowed = scoped({ deterministicKinds: ["domain"], hosts: ["@example/host"] });
    expect(ambient("packages/model", narrowed)).toEqual([]);
    for (const dir of ["packages/orders", "packages/stripe", "packages/db"]) {
      expect(ambient(dir, narrowed), dir).toHaveLength(3);
    }
    expect(ambient("packages/host", scoped({ deterministicKinds: ["platform"] }))).toHaveLength(3);

    expect(ambient("packages/unknown", hosted)).toEqual([]);
    expect(ambient("packages/orders", [])).toEqual([]);
    expect(
      runRule("no-ambient-time-or-random", "/elsewhere/packages/orders/a.ts", hosted, visits),
    ).toEqual([]);

    const [message] = ambient("packages/stripe", hosted);
    expect(message).toContain(
      "@example/stripe (vendor) must not read ambient time with `new Date()`.",
    );
    expect(message).toContain("[safe] Read time from Clock or DateTime.now");
    expect(message).toContain("(run `starship explain starship-effect/no-ambient-time-or-random`)");
  });

  test("no-ambient-time-or-random scopes a single-package repository's root workspace at '.' to every file under the root", () => {
    const visits: ReadonlyArray<Visit> = [["MemberExpression", member("Date", "now")]];
    const ambient = (file: string, kind: string): ReadonlyArray<string> =>
      runRule(
        "no-ambient-time-or-random",
        file,
        [{ root: ROOT, workspaces: [{ name: "@example/solo", dir: ".", kind }] }],
        visits,
      );
    expect(ambient(at(".", "src/clock.ts"), "domain")).toHaveLength(1);
    expect(ambient(at(".", "clock.ts"), "domain")).toHaveLength(1);
    expect(ambient(at(".", "src/clock.ts"), "tooling")).toEqual([]);
    expect(ambient("/elsewhere/src/clock.ts", "domain")).toEqual([]);
  });

  test("no-ambient-time-or-random refuses clock reads in source and tests, refuses lenient date parsing outside tests, and allows dates built from epoch milliseconds", () => {
    const clockReads: ReadonlyArray<Visit> = [
      ["NewExpression", newDate()],
      [
        "NewExpression",
        { type: "NewExpression", callee: member("globalThis", "Date"), arguments: [] },
      ],
      ["MemberExpression", member("Date", "now")],
      ["MemberExpression", chain("globalThis", "Date", "now")],
      [
        "MemberExpression",
        { type: "MemberExpression", object: id("Date"), property: literal("now"), computed: true },
      ],
    ];
    const parses: ReadonlyArray<Visit> = [
      ["MemberExpression", member("Date", "parse")],
      ["NewExpression", newDate(literal("2026-01-01T00:00:00Z"))],
      ["NewExpression", newDate({ type: "TemplateLiteral" })],
      [
        "NewExpression",
        newDate({
          type: "BinaryExpression",
          operator: "+",
          left: id("day"),
          right: literal("T00:00:00Z"),
        }),
      ],
    ];
    const allowed: ReadonlyArray<Visit> = [
      ["NewExpression", newDate({ type: "Literal", value: 0 })],
      ["NewExpression", newDate(id("ms"))],
      ["NewExpression", newDate(call("Date", "UTC"))],
      [
        "NewExpression",
        newDate({ type: "BinaryExpression", operator: "+", left: id("ms"), right: id("offset") }),
      ],
      ["NewExpression", { type: "NewExpression", callee: id("Other"), arguments: [] }],
      ["MemberExpression", member("Date", "UTC")],
      ["MemberExpression", member("DateTime", "now")],
      ["MemberExpression", member("Clock", "currentTimeMillis")],
      ["MemberExpression", chain("other", "Date", "now")],
      [
        "MemberExpression",
        { type: "MemberExpression", object: id("Date"), property: id("now"), computed: true },
      ],
    ];
    const visits = [...clockReads, ...parses, ...allowed];
    const source = runRule(
      "no-ambient-time-or-random",
      at("packages/orders", "src/order.ts"),
      scoped(),
      visits,
    );
    expect(source).toHaveLength(clockReads.length + parses.length);
    expect(source[0]).toContain("must not read ambient time with `new Date()`.");
    expect(source[2]).toContain("must not read ambient time with `Date.now`.");
    expect(source[3]).toContain("must not read ambient time with `globalThis.Date.now`.");
    expect(source[clockReads.length]).toContain("must not parse dates with `Date.parse`.");
    expect(source[clockReads.length + 1]).toContain(
      "must not parse dates with `new Date(string)`.",
    );

    for (const file of ["src/order.test.ts", "src/order.oracle.test.ts"]) {
      expect(
        runRule("no-ambient-time-or-random", at("packages/orders", file), scoped(), visits),
        file,
      ).toHaveLength(clockReads.length);
    }
  });

  test("no-ambient-time-or-random refuses every raw randomness and key generation API however it is reached, in source and tests, and allows deterministic crypto", () => {
    const aliased = (imported: string, local: string): AstNode => ({
      type: "ImportSpecifier",
      imported: id(imported),
      local: id(local),
      importKind: "value",
    });
    const deterministic = [
      "createHash",
      "createHmac",
      "timingSafeEqual",
      "scrypt",
      "pbkdf2",
      "createCipheriv",
      "createDecipheriv",
    ];
    const generators = [
      "randomBytes",
      "randomUUID",
      "randomInt",
      "randomFill",
      "randomFillSync",
      "getRandomValues",
      "generateKey",
      "generateKeySync",
      "generateKeyPair",
      "generateKeyPairSync",
      "generatePrime",
      "generatePrimeSync",
    ];
    const bindings: ReadonlyArray<Visit> = [
      [
        "ImportDeclaration",
        importOf("node:crypto", [
          { type: "ImportNamespaceSpecifier", local: id("nodeCrypto") },
          aliased("webcrypto", "wc"),
          named("subtle"),
          ...Array.map(deterministic, (name) => named(name)),
          named("randomBytes", "type"),
        ]),
      ],
      [
        "ImportDeclaration",
        importOf("crypto", [{ type: "ImportDefaultSpecifier", local: id("nc") }]),
      ],
      ["ImportDeclaration", importOf("node:crypto", [named("randomUUID")], "type")],
      ["ImportDeclaration", importOf("./crypto.ts", [named("randomBytes")])],
    ];
    const imports: ReadonlyArray<Visit> = [
      [
        "ImportDeclaration",
        importOf(
          "node:crypto",
          Array.map(generators, (name) => named(name)),
        ),
      ],
      ["ImportDeclaration", importOf("crypto", [aliased("randomBytes", "entropy")])],
      [
        "ExportNamedDeclaration",
        {
          type: "ExportNamedDeclaration",
          source: literal("node:crypto"),
          specifiers: [{ type: "ExportSpecifier", local: id("randomInt") }],
        },
      ],
    ];
    const reads: ReadonlyArray<Visit> = [
      ["MemberExpression", member("Math", "random")],
      ["MemberExpression", member("crypto", "randomUUID")],
      ["MemberExpression", member("crypto", "getRandomValues")],
      ["MemberExpression", chain("crypto", "subtle", "generateKey")],
      ["MemberExpression", chain("globalThis", "crypto", "randomUUID")],
      ["MemberExpression", chain("window", "crypto", "getRandomValues")],
      ["MemberExpression", member("nodeCrypto", "randomBytes")],
      ["MemberExpression", chain("nodeCrypto", "webcrypto", "getRandomValues")],
      ["MemberExpression", chain("nodeCrypto", "subtle", "generateKey")],
      ["MemberExpression", member("nc", "randomInt")],
      ["MemberExpression", member("wc", "randomUUID")],
      ["MemberExpression", member("subtle", "generateKey")],
    ];
    const allowed: ReadonlyArray<Visit> = [
      ...Array.map(
        ["digest", "importKey", "exportKey", "sign", "verify", "encrypt", "decrypt"],
        (method): Visit => ["MemberExpression", chain("crypto", "subtle", method)],
      ),
      ["MemberExpression", member("crypto", "subtle")],
      ["MemberExpression", member("nodeCrypto", "createHash")],
      ["MemberExpression", chain("wc", "subtle", "digest")],
      ["MemberExpression", member("subtle", "verify")],
      ["MemberExpression", member("Random", "next")],
      ["MemberExpression", member("Random", "nextIntBetween")],
      ["MemberExpression", chain("other", "crypto", "randomUUID")],
      ["MemberExpression", member("Other", "random")],
    ];
    const banned = generators.length + 2 + reads.length;
    const visits = [...bindings, ...imports, ...reads, ...allowed];
    const file = at("packages/stripe", "src/client.ts");

    const messages = runRule("no-ambient-time-or-random", file, scoped(), visits);
    expect(messages).toHaveLength(banned);
    expect(messages[0]).toContain(
      '@example/stripe (vendor) must not read ambient randomness with `randomBytes` from "node:crypto".',
    );
    expect(messages[generators.length]).toContain('`randomBytes` from "crypto"');
    expect(messages[generators.length + 1]).toContain('`randomInt` from "node:crypto"');
    expect(messages[generators.length + 2]).toContain(
      "must not read ambient randomness with `Math.random`.",
    );
    expect(messages.at(-1)).toContain("`subtle.generateKey`");

    expect(
      runRule(
        "no-ambient-time-or-random",
        at("packages/stripe", "src/client.test.ts"),
        scoped(),
        visits,
      ),
    ).toHaveLength(banned);
    expect(
      runRule("no-ambient-time-or-random", file, scoped(), [...imports, ...allowed]),
    ).toHaveLength(generators.length + 2);
    expect(
      runRule("no-ambient-time-or-random", at("apps/api", "src/client.ts"), scoped(), visits),
    ).toEqual([]);
  });

  test("no-service-constructor-imports keeps live layers out of the deterministic kinds only", () => {
    const visits: ReadonlyArray<Visit> = [
      ["ImportDeclaration", importOf("./mailer.live.ts", [named("Mailer")])],
      ["ImportDeclaration", importOf("./mailer.ts", [named("MailerLive"), named("Live")])],
    ];
    expect(
      runRule("no-service-constructor-imports", at("packages/orders", "a.ts"), scoped(), visits),
    ).toHaveLength(2);
    for (const dir of ["packages/ledger", "packages/stripe", "apps/api"]) {
      expect(
        runRule("no-service-constructor-imports", at(dir, "a.ts"), scoped(), visits),
        dir,
      ).toEqual([]);
    }
  });

  test("no-service-constructor-imports lets contract tests and testkits import live layers, and refuses them in oracles and `new` on a service everywhere", () => {
    const imports: ReadonlyArray<Visit> = [
      ["ImportDeclaration", importOf("./mailer.live.ts", [named("Mailer")])],
      ["ImportDeclaration", importOf("@example/db/runtime", [named("DatabaseLive")])],
    ];
    const construction: ReadonlyArray<Visit> = [
      ["ClassDeclaration", serviceClass("Mailer", { shape: true })],
      ["NewExpression", { type: "NewExpression", callee: id("Mailer"), arguments: [] }],
    ];
    const messages = (dir: string, file: string): ReadonlyArray<string> =>
      runRule("no-service-constructor-imports", at(dir, file), scoped(), [
        ...imports,
        ...construction,
      ]);
    for (const dir of ["packages/orders", "packages/model"]) {
      for (const file of ["a.contract.test.ts", "a.test.ts", "a.spec.tsx", "a.testkit.ts"]) {
        const found = messages(dir, `src/repo/${file}`);
        expect(found, `${dir} ${file}`).toHaveLength(1);
        expect(found[0]).toContain("Do not instantiate Context.Service `Mailer` with `new`.");
      }
      for (const file of ["a.ts", "a.oracle.test.ts", "a.oracle.test.tsx"]) {
        const found = messages(dir, `src/${file}`);
        expect(found, `${dir} ${file}`).toHaveLength(3);
        expect(found[0]).toContain('must not import live service module "./mailer.live.ts".');
        expect(found[1]).toContain("must not import live service layer `DatabaseLive`.");
      }
    }
  });

  test("no-effect-run and no-vendor-transport spare every test kind and testkit, and refuse the production file beside them", () => {
    const transport: ReadonlyArray<Visit> = [
      ["ImportDeclaration", importOf("effect/http", [named("FetchHttpClient")])],
    ];
    for (const file of [
      "a.contract.test.ts",
      "a.oracle.test.ts",
      "a.testkit.ts",
      "a.testkit.tsx",
    ]) {
      for (const dir of ["packages/orders", "packages/model", "packages/stripe", "packages/db"]) {
        expect(
          runRule("no-effect-run", at(dir, `src/${file}`), scoped(), RUNTIME_CALLS),
          `${dir} ${file}`,
        ).toEqual([]);
      }
      expect(
        runRule("no-vendor-transport", at("packages/stripe", `src/${file}`), scoped(), transport),
        file,
      ).toEqual([]);
    }
    for (const file of ["a.ts", "testkit.ts"]) {
      expect(
        runRule("no-effect-run", at("packages/stripe", `src/${file}`), scoped(), RUNTIME_CALLS),
        file,
      ).toHaveLength(6);
      expect(
        runRule("no-vendor-transport", at("packages/stripe", `src/${file}`), scoped(), transport),
        file,
      ).toHaveLength(1);
    }
  });

  test("no-schema-class refuses Schema.Class and Schema.TaggedClass however Schema is imported, and allows errors, opaque structs, and Data classes", () => {
    const aliased = (imported: string, local: string): AstNode => ({
      type: "ImportSpecifier",
      imported: id(imported),
      local: id(local),
      importKind: "value",
    });
    const imports: ReadonlyArray<Visit> = [
      ["ImportDeclaration", importOf("effect", [named("Schema"), named("Data")])],
      ["ImportDeclaration", importOf("effect", [aliased("Schema", "S")])],
      [
        "ImportDeclaration",
        importOf("effect/Schema", [
          { type: "ImportNamespaceSpecifier", local: id("Sch") },
          aliased("TaggedClass", "Tagged"),
          aliased("Struct", "Struct"),
        ]),
      ],
    ];
    const banned: ReadonlyArray<Visit> = [
      ["CallExpression", call("Schema", "Class")],
      ["CallExpression", call("S", "TaggedClass")],
      ["CallExpression", call("Sch", "Class")],
      ["CallExpression", { type: "CallExpression", callee: id("Tagged"), arguments: [] }],
    ];
    const allowed: ReadonlyArray<Visit> = [
      ["CallExpression", call("Schema", "TaggedError")],
      ["CallExpression", call("Schema", "TaggedErrorClass")],
      ["CallExpression", call("Schema", "Opaque")],
      ["CallExpression", call("Schema", "TaggedStruct")],
      ["CallExpression", call("Data", "TaggedClass")],
      ["CallExpression", call("Other", "Class")],
      ["CallExpression", { type: "CallExpression", callee: id("Struct"), arguments: [] }],
    ];
    const file = at("packages/model", "src/pulse.ts");

    const messages = runRule("no-schema-class", file, [], [...imports, ...banned, ...allowed]);
    expect(messages).toHaveLength(banned.length);
    expect(messages[0]).toContain("`Schema.Class`");
    expect(messages[1]).toContain("`Schema.TaggedClass`");
    expect(messages[0]).toContain("Schema.Opaque");
    expect(messages[0]).toContain("(run `starship explain starship-effect/no-schema-class`)");

    expect(runRule("no-schema-class", file, [], banned)).toEqual([]);
    expect(
      runRule(
        "no-schema-class",
        file,
        [],
        [["ImportDeclaration", importOf("effect", [named("Schema")], "type")], ...banned],
      ),
    ).toEqual([]);
  });

  test("no-vendor-transport refuses every import spelling of a concrete HTTP transport in vendors and allows the abstract client", () => {
    const visits: ReadonlyArray<Visit> = [
      [
        "ImportDeclaration",
        importOf("effect/http", [named("FetchHttpClient"), named("HttpClient")]),
      ],
      [
        "ImportDeclaration",
        importOf("@effect/platform-node/NodeHttpClient", [
          { type: "ImportNamespaceSpecifier", local: id("NodeHttpClient") },
        ]),
      ],
      ["ImportDeclaration", importOf("@effect/platform-bun", [named("BunHttpClient")])],
      ["ImportDeclaration", importOf("effect/http", [named("FetchHttpClient")], "type")],
      ["ImportDeclaration", importOf("effect/http", [named("FetchHttpClient", "type")])],
      [
        "ImportDeclaration",
        importOf("effect/http", [{ type: "ImportNamespaceSpecifier", local: id("Http") }]),
      ],
      ["MemberExpression", member("Http", "FetchHttpClient")],
      ["MemberExpression", member("Http", "HttpClient")],
      ["MemberExpression", member("Other", "FetchHttpClient")],
      [
        "ExportNamedDeclaration",
        {
          type: "ExportNamedDeclaration",
          source: literal("@effect/platform-node"),
          specifiers: [{ type: "ExportSpecifier", local: id("NodeHttpClient") }],
        },
      ],
      [
        "ImportExpression",
        { type: "ImportExpression", source: literal("effect/http/FetchHttpClient") },
      ],
      ["ImportDeclaration", importOf("effect/http/HttpClient", [named("HttpClient")])],
      ["ImportDeclaration", importOf("effect/http", [named("HttpClientRequest")])],
    ];

    const vendor = runRule(
      "no-vendor-transport",
      at("packages/stripe", "client.ts"),
      scoped(),
      visits,
    );
    expect(vendor).toHaveLength(6);
    expect(vendor[0]).toContain("`FetchHttpClient`");
    expect(vendor[0]).toContain("Depend on HttpClient.HttpClient");
    expect(
      runRule("no-vendor-transport", at("packages/orders", "client.ts"), scoped(), visits),
    ).toEqual([]);
    expect(
      runRule("no-vendor-transport", at("packages/stripe", "client.test.ts"), scoped(), visits),
    ).toEqual([]);
  });

  test("prefer-inferred-service flags a concrete service that spells out its shape and builds it in static layer, and spares ports and inferred services", () => {
    const concrete: ReadonlyArray<AstNode> = [
      serviceClass("Effectful", {
        shape: true,
        members: [staticProperty("layer", layerOf("effect"))],
      }),
      serviceClass("Scoped", {
        shape: true,
        members: [staticProperty("layer", layerOf("scoped"))],
      }),
      serviceClass("Synced", { shape: true, members: [staticProperty("layer", layerOf("sync"))] }),
      serviceClass("Unwrapped", {
        shape: true,
        members: [staticProperty("layer", layerOf("unwrap"))],
      }),
      serviceClass("Curried", {
        shape: true,
        members: [
          staticProperty(
            "layer",
            callOf(callOf(member("Layer", "succeed"), id("Curried")), call("Curried", "of")),
          ),
        ],
      }),
      serviceClass("Piped", {
        shape: true,
        members: [
          staticProperty(
            "layer",
            callOf(
              { type: "MemberExpression", object: layerOf("effect"), property: id("pipe") },
              callOf(member("Layer", "provide"), id("Database")),
            ),
          ),
        ],
      }),
      serviceClass("Asserted", {
        shape: true,
        members: [
          staticProperty("layer", { type: "TSSatisfiesExpression", expression: layerOf("effect") }),
        ],
      }),
      serviceClass("Expressed", {
        shape: true,
        type: "ClassExpression",
        members: [staticProperty("layer", layerOf("effect"))],
      }),
    ];
    const spared: ReadonlyArray<AstNode> = [
      serviceClass("Port", { shape: true }),
      serviceClass("PortWithFake", {
        shape: true,
        members: [staticProperty("layerFake", layerOf("succeed"))],
      }),
      serviceClass("Inferred", {
        shape: false,
        members: [staticProperty("layer", layerOf("effect"))],
      }),
      serviceClass("Instance", {
        shape: true,
        members: [staticProperty("layer", layerOf("effect"), false)],
      }),
      serviceClass("Helper", {
        shape: true,
        members: [staticProperty("layer", callOf(id("buildLayer")))],
      }),
      serviceClass("Elsewhere", {
        shape: true,
        members: [staticProperty("layer", callOf(member("Other", "effect")))],
      }),
      serviceClass("Piping", {
        shape: true,
        members: [
          staticProperty(
            "layer",
            callOf({ type: "MemberExpression", object: callOf(id("make")), property: id("pipe") }),
          ),
        ],
      }),
      serviceClass("Tagged", {
        shape: true,
        module: "Schema",
        members: [staticProperty("layer", layerOf("effect"))],
      }),
      {
        type: "ClassDeclaration",
        id: id("Plain"),
        superClass: null,
        body: { type: "ClassBody", body: [] },
      },
    ];
    const visits: ReadonlyArray<Visit> = Array.map([...concrete, ...spared], (node): Visit => [
      node.type,
      node,
    ]);

    const messages = runRule(
      "prefer-inferred-service",
      at("packages/orders", "src/orders.ts"),
      [],
      visits,
    );
    expect(messages).toHaveLength(concrete.length);
    expect(messages[0]).toContain(
      "`Effectful` spells out its service shape and also builds it in `static layer`.",
    );
    expect(messages[0]).toContain(
      "[safe] Declare `class X extends Context.Service<X>()(id, { make })`",
    );
    expect(messages[0]).toContain(
      "(run `starship explain starship-effect/prefer-inferred-service`)",
    );
    expect(messages.at(-1)).toContain("`Expressed`");
  });

  test("one-http-api-group reports one finding per file that names each repeated constructor, its count, and its groups, and spares tests", () => {
    const program: Visit = ["Program:exit", { type: "Program" }];
    const visits: ReadonlyArray<Visit> = [
      ["CallExpression", callOf(member("HttpApiGroup", "make"), literal("orders"))],
      ["CallExpression", callOf(member("HttpApiBuilder", "group"), id("Api"), literal("orders"))],
      ["CallExpression", callOf(member("HttpApiGroup", "make"), literal("refunds"))],
      ["CallExpression", callOf(member("HttpApiGroup", "add"), id("endpoint"))],
      ["CallExpression", callOf(member("Other", "make"), literal("x"))],
      ["CallExpression", callOf(member("HttpApiGroup", "make"), literal("payouts"))],
      ["CallExpression", callOf(member("HttpApiBuilder", "group"), id("Api"), id("name"))],
      program,
    ];
    const messages = runRule("one-http-api-group", at("apps/api", "src/api.ts"), [], visits);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(
      "This file calls `HttpApiGroup.make` 3 times (orders, refunds, payouts) and `HttpApiBuilder.group` 2 times; keep one group per file.",
    );
    expect(messages[0]).toContain("(run `starship explain starship-effect/one-http-api-group`)");

    expect(runRule("one-http-api-group", at("apps/api", "src/api.test.ts"), [], visits)).toEqual(
      [],
    );
    expect(
      runRule(
        "one-http-api-group",
        at("apps/api", "src/orders.ts"),
        [],
        [...visits.slice(0, 2), program],
      ),
    ).toEqual([]);
    expect(
      runRule(
        "one-http-api-group",
        at("apps/api", "src/refunds.ts"),
        [],
        [...visits.slice(2, 4), program],
      ),
    ).toEqual([]);
  });

  test("http-api-error-reporter-ignore flags tagged errors with an httpApiStatus below 500 that do not set [ErrorReporter.ignore] = true on their instances", () => {
    expect(
      unignored([
        IGNORE_IMPORT,
        httpError("Absent", ""),
        httpError("Reported", "readonly [ErrorReporter.ignore] = false;"),
        httpError("Static", "static readonly [ErrorReporter.ignore] = true;"),
        httpError("Named", "readonly ignore = true;"),
        httpError("Wrong", "readonly [ErrorReporter.other] = true;"),
        httpError("Computed", "readonly [ErrorReporter.ignore] = Boolean(1);"),
        httpError("Quoted", "", '{ "httpApiStatus": 409 }'),
        "const NOT_FOUND = 404;",
        "const GATEWAY_ERROR = 502;",
        httpError("ConstClient", "", "{ httpApiStatus: NOT_FOUND }"),
        httpError("ConstServer", "", "{ httpApiStatus: GATEWAY_ERROR }"),
        httpError("Dynamic", "", "{ httpApiStatus: Status.NotFound }"),
        httpError("ServerFault", "", "{ httpApiStatus: 500 }"),
        httpError(
          "Unavailable",
          "readonly [ErrorReporter.ignore] = false;",
          "{ httpApiStatus: 503 }",
        ),
      ]),
    ).toEqual([
      "Absent",
      "Reported",
      "Static",
      "Named",
      "Wrong",
      "Computed",
      "Quoted",
      "ConstClient",
      "Dynamic",
    ]);
  });

  test("http-api-error-reporter-ignore accepts unwrapped true values, 5xx faults, errors without a status, tests, and testkits", () => {
    expect(
      unignored([
        IGNORE_IMPORT,
        httpError("Plain", "readonly [ErrorReporter.ignore] = true;"),
        httpError("Override", "override readonly [ErrorReporter.ignore] = true;"),
        httpError("AsConst", "override readonly [ErrorReporter.ignore] = true as const;"),
        httpError(
          "ServerIgnored",
          "override readonly [ErrorReporter.ignore] = true;",
          "{ httpApiStatus: 503 }",
        ),
        httpError("Fault", "", "{ description: 'x' }"),
        'export class Bare extends Schema.TaggedError<Bare>()("Bare", {}) {}',
      ]),
    ).toEqual([]);
    expect(
      unignored([
        'import * as Schema from "effect/Schema";',
        'import * as Reporter from "effect/ErrorReporter";',
        httpError("Subpath", "override readonly [Reporter.ignore] = true;"),
        httpError("Missing", ""),
      ]),
    ).toEqual(["Missing"]);
    expect(
      unignored([
        'import { Schema } from "effect";',
        'import { ErrorReporter } from "./reporter.ts";',
        httpError("Foreign", "override readonly [ErrorReporter.ignore] = true;"),
      ]),
    ).toEqual(["Foreign"]);
    expect(
      unignored(['import { Schema } from "./schema.ts";', httpError("NotEffect", "")]),
    ).toEqual([]);
    expect(unignored([IGNORE_IMPORT, httpError("Absent", "")], "src/api.test.ts")).toEqual([]);
    expect(unignored([IGNORE_IMPORT, httpError("Absent", "")], "src/api.testkit.ts")).toEqual([]);
  });
});
