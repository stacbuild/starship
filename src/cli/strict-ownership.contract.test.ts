import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Array, Order, Record, Result, Schema } from "effect";
import type { StarshipConfigInput, WorkspaceDecl } from "../core/index.ts";
import { compilePolicy } from "../core/index.ts";
import { discoverWorkspaces, loadStarshipConfig } from "../dag/index.ts";
import { runExplainKinds } from "./explain-kinds.ts";
import { runOracleCommand } from "./index.ts";
import { selectedOracleNames, strictPackagesOf } from "./strict-ownership.ts";

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const CONFIG: StarshipConfigInput = {
  workspaces: {
    packages: {
      "@example/orders": { kind: "domain" },
      "@example/refunds": { kind: "domain" },
      "@example/stripe": { kind: "vendor" },
      "@example/model": { kind: "shared" },
      "@example/http": { kind: "platform" },
      "@example/db": { kind: "platform" },
      "@example/web": { kind: "service" },
    },
  },
  packs: [
    { pack: "core" },
    { pack: "ioWalls", httpPackages: ["@example/http"] },
    { pack: "oracle", strict: [{ packages: ["@example/http"], exclude: ["src/client.ts"] }] },
    { pack: "sunsets" },
  ],
};

const LEDGER = `- id: legacy-oracles
  paths: [packages]
  reason: The legacy modules have no oracles yet.
  trigger: { kind: state, check: Oracles own the legacy modules }
  expires: "2099-01-01"
  remove: Write the oracles.
  owner: alice
  waiveOwnership:
    - { path: packages/*/src/legacy.ts }
    - { path: packages/orders/refunds/src/old/** }
`;

const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

const PURE = "export const double = (value: number): number => value * 2;\n";
const DB_ADAPTER =
  'import { sql } from "@example/db";\nexport const list = () => sql`select * from orders`;\n';
const HTTP_ADAPTER =
  'import { HttpClient } from "@example/http";\nexport const charge = HttpClient.post;\n';
const DNS_ADAPTER =
  'import { resolveTxt } from "node:dns/promises";\nexport const records = (host: string) => resolveTxt(host);\n';
const DNS_TYPES = 'export type { MxRecord } from "node:dns";\n';

const DIRS: Readonly<Record<string, string>> = {
  orders: "packages/orders",
  refunds: "packages/orders/refunds",
  stripe: "packages/stripe",
  model: "packages/model",
  http: "packages/http",
  db: "packages/db",
  web: "packages/web",
};

const manifestOf = (name: string): string =>
  json(
    name === "db"
      ? {
          name: "@example/db",
          exports: "./src/index.ts",
          dependencies: { "drizzle-orm": "1.0.0" },
        }
      : { name: `@example/${name}` },
  );

function repo(files: Readonly<Record<string, string>> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "starship-strict-"));
  roots.push(root);
  const all: Readonly<Record<string, string>> = {
    "package.json": json({
      name: "root",
      private: true,
      workspaces: ["packages/*", "packages/orders/refunds"],
    }),
    "starship.config.ts": `export default ${json(CONFIG)};\n`,
    "sunsets.yaml": LEDGER,
    ...Record.fromEntries(
      Array.map(Record.toEntries(DIRS), ([name, dir]) => [`${dir}/package.json`, manifestOf(name)]),
    ),
    "packages/orders/src/legacy.ts": PURE,
    "packages/orders/src/repo/orders.ts": DB_ADAPTER,
    "packages/orders/src/repo/stowaway.ts": PURE,
    "packages/orders/refunds/src/repo/refunds.ts": DB_ADAPTER,
    "packages/orders/refunds/src/legacy.ts": PURE,
    "packages/stripe/src/http/client.ts": HTTP_ADAPTER,
    "packages/stripe/src/legacy.ts": PURE,
    "packages/model/src/legacy.ts": PURE,
    "packages/db/src/index.ts": 'export * from "drizzle-orm";\n',
    ...files,
  };
  for (const [file, text] of Record.toEntries(all)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function repoWhoseDatabaseCannotBeRead(): string {
  const root = repo();
  const entry = join(root, "packages/db/src/index.ts");
  rmSync(entry);
  symlinkSync("index.ts", entry);
  return root;
}

function strictOf(root: string, names?: ReadonlySet<string>) {
  const config = Result.getOrThrow(loadStarshipConfig(root));
  const policy = compilePolicy(
    config,
    Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir })),
  );
  return Result.map(strictPackagesOf(root, config, policy, names), (strict) =>
    Record.fromEntries(strict),
  );
}

const strictEntriesOf = (root: string, names?: ReadonlySet<string>) =>
  Result.getOrThrow(strictOf(root, names));

const Report = Schema.Struct({
  packages: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      strictOwnership: Schema.Boolean,
      strictExclude: Schema.Array(Schema.String),
      problems: Schema.Array(Schema.String),
    }),
  ),
});

async function oracle(cwd: string, ...targets: ReadonlyArray<string>) {
  const stdout: Array<string> = [];
  const exitCode = await runOracleCommand(["--ownership-only", "--json", ...targets], cwd, {
    stdout: (text) => {
      stdout.push(text);
    },
    stderr: () => undefined,
  });
  const { packages } = Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(Report))(Array.join(stdout, "")),
  );
  return { exitCode, packages };
}

const MODEL = {
  name: "@example/model",
  strictOwnership: true,
  strictExclude: ["src/legacy.ts"],
  problems: [],
};

const PARSERS_ON: StarshipConfigInput = {
  ...CONFIG,
  workspaces: {
    packages: {
      ...CONFIG.workspaces.packages,
      "@example/stripe": { kind: "vendor", vendor: { parsers: true } },
    },
  },
};

const PARSER_FILES = {
  "packages/stripe/src/parsers/shopify/html.ts": PURE,
  "packages/stripe/src/parsers/humanitix.ts": PURE,
};

const configured = (config: StarshipConfigInput): Readonly<Record<string, string>> => ({
  ...PARSER_FILES,
  "starship.config.ts": `export default ${json(config)};\n`,
});

describe("strict ownership of src/parsers/**", () => {
  test("a vendor with parsers turned on leaves them out, and another vendor does not", async () => {
    const on = repo(configured(PARSERS_ON));
    expect(strictEntriesOf(on, new Set(["@example/stripe"]))).toEqual({
      "@example/stripe": {
        exclude: ["src/parsers/**", "src/http/client.ts", "src/legacy.ts"],
        isStrictKind: true,
      },
    });
    expect(await oracle(on, "@example/stripe")).toMatchObject({
      exitCode: 0,
      packages: [{ strictOwnership: true, problems: [] }],
    });
    const off = await oracle(repo(PARSER_FILES), "@example/stripe");
    expect(off.exitCode).not.toBe(0);
    expect(off.packages[0]?.strictExclude).toEqual(["src/http/client.ts", "src/legacy.ts"]);
    const problems = Array.join(off.packages[0]?.problems ?? [], "\n");
    expect(problems).toContain("src/parsers/shopify/html.ts");
    expect(problems).toContain("src/parsers/humanitix.ts");
  });

  test("the rest of a vendor with parsers turned on still needs an oracle", async () => {
    for (const file of ["src/_shared/price.ts", "src/index.ts", "src/parsersx/price.ts"]) {
      const root = repo({ ...configured(PARSERS_ON), [`packages/stripe/${file}`]: PURE });
      const run = await oracle(root, "@example/stripe");
      expect(run.exitCode, file).not.toBe(0);
      expect(run.packages[0]?.problems[0], file).toContain(`no oracle owns ${file}`);
    }
  });

  test("a config that turns parsers on outside kind vendor does not load", () => {
    for (const [name, kind] of [
      ["@example/orders", "domain"],
      ["@example/model", "shared"],
    ] as const) {
      const root = repo(
        configured({
          ...CONFIG,
          workspaces: {
            packages: {
              ...CONFIG.workspaces.packages,
              [name]: { kind, vendor: { parsers: true } },
            },
          },
        }),
      );
      const loaded = loadStarshipConfig(root);
      expect(Result.isFailure(loaded) ? loaded.failure : "", kind).toContain(
        `"${name}": "vendor" is allowed only on kind "vendor", not "${kind}"`,
      );
    }
  });
});

const stripeWith = (vendor: { readonly parsers?: boolean; readonly drivers?: boolean }) =>
  `export default ${json({
    ...CONFIG,
    workspaces: {
      packages: { ...CONFIG.workspaces.packages, "@example/stripe": { kind: "vendor", vendor } },
    },
  })};\n`;

const DRIVER_FILES = {
  "packages/stripe/src/drivers/shopify/checkout.ts": PURE,
  "packages/stripe/src/drivers/catalog.ts": PURE,
};

describe("strict ownership of src/drivers/**", () => {
  const ADAPTERS = ["src/http/client.ts", "src/legacy.ts"];

  test("a vendor with drivers turned on leaves them out, beside parsers or alone", async () => {
    for (const [vendor, exclude] of [
      [{ drivers: true }, ["src/drivers/**", ...ADAPTERS]],
      [{ parsers: true, drivers: true }, ["src/parsers/**", "src/drivers/**", ...ADAPTERS]],
    ] as const) {
      const root = repo({ ...DRIVER_FILES, "starship.config.ts": stripeWith(vendor) });
      expect(strictEntriesOf(root, new Set(["@example/stripe"]))).toEqual({
        "@example/stripe": { exclude, isStrictKind: true },
      });
      expect(await oracle(root, "@example/stripe")).toMatchObject({
        exitCode: 0,
        packages: [{ strictOwnership: true, problems: [] }],
      });
    }
  });

  test("drivers off, unset, or with only parsers on leaves src/drivers/** to an oracle", async () => {
    for (const [vendor, exclude] of [
      [{ drivers: false }, ADAPTERS],
      [{}, ADAPTERS],
      [{ parsers: true }, ["src/parsers/**", ...ADAPTERS]],
    ] as const) {
      const root = repo({ ...DRIVER_FILES, "starship.config.ts": stripeWith(vendor) });
      const run = await oracle(root, "@example/stripe");
      expect(run.exitCode).not.toBe(0);
      expect(run.packages[0]?.strictExclude).toEqual(exclude);
      const problems = Array.join(run.packages[0]?.problems ?? [], "\n");
      expect(problems).toContain("src/drivers/shopify/checkout.ts");
      expect(problems).toContain("src/drivers/catalog.ts");
    }
  });

  test("the rest of a vendor with drivers turned on still needs an oracle", async () => {
    for (const file of ["src/price.ts", "src/parsers/cart.ts", "src/driversx/price.ts"]) {
      const root = repo({
        ...DRIVER_FILES,
        "starship.config.ts": stripeWith({ drivers: true }),
        [`packages/stripe/${file}`]: PURE,
      });
      const run = await oracle(root, "@example/stripe");
      expect(run.exitCode, file).not.toBe(0);
      expect(run.packages[0]?.problems[0], file).toContain(`no oracle owns ${file}`);
    }
  });
});

const PAGE_SCRIPT = lines(
  "export const readCart = (kind: number) => {",
  ...Array.map(Array.range(1, 14), (index) => `  if (kind === ${index}) return ${index * 2};`),
  '  return document.querySelectorAll("[data-line]").length;',
  "};",
);

const inStripe = (files: ReadonlyArray<string>): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(files, (file): [string, string] => [`packages/stripe/${file}`, PAGE_SCRIPT]),
  );

describe("strict ownership of *.page-script.{ts,mts,cts} files", () => {
  const HTTP_PAGE_SCRIPTS = Array.map(
    ["cts", "mts", "ts"],
    (extension) => `src/http/cart.page-script.${extension}`,
  );
  const DRIVER_PAGE_SCRIPTS = Array.map(
    ["cts", "mts", "ts"],
    (extension) => `src/drivers/cart.page-script.${extension}`,
  );
  test("a vendor leaves them out of src/http/**, and of src/drivers/** with drivers turned on", async () => {
    const root = repo({
      ...inStripe([...HTTP_PAGE_SCRIPTS, ...DRIVER_PAGE_SCRIPTS]),
      "starship.config.ts": stripeWith({ drivers: true }),
    });
    const strict = strictEntriesOf(root, new Set(["@example/stripe"]))["@example/stripe"];
    expect(Array.sort(strict?.exclude ?? [], Order.String)).toEqual(
      Array.sort(
        ["src/drivers/**", ...HTTP_PAGE_SCRIPTS, "src/http/client.ts", "src/legacy.ts"],
        Order.String,
      ),
    );
    expect(await oracle(root, "@example/stripe")).toMatchObject({
      exitCode: 0,
      packages: [{ strictOwnership: true, problems: [] }],
    });
  });

  test("a page script in the core, or in src/drivers/** with drivers off, still needs an oracle", async () => {
    for (const file of ["src/cart.page-script.ts", ...DRIVER_PAGE_SCRIPTS]) {
      const run = await oracle(repo(inStripe([file])), "@example/stripe");
      expect(run.exitCode, file).not.toBe(0);
      expect(run.packages[0]?.problems[0], file).toContain(`no oracle owns ${file}`);
    }
  });
});

const withPackages = (packages: StarshipConfigInput["workspaces"]["packages"]): string =>
  `export default ${json({
    ...CONFIG,
    workspaces: { packages: { ...CONFIG.workspaces.packages, ...packages } },
  })};\n`;

const READS_ON = withPackages({ "@example/orders": { kind: "domain", domain: { reads: true } } });

const SCHEMAS_ON = withPackages({
  "@example/model": { kind: "shared", shared: { schemas: true } },
});

describe("strict ownership of src/reads/** and src/schemas/**", () => {
  const READ_FILES = {
    "packages/orders/src/repo/stowaway.ts": DB_ADAPTER,
    "packages/orders/src/reads/dashboard.ts": PURE,
    "packages/orders/src/reads/orders/totals.ts": PURE,
  };
  const SCHEMA_FILES = {
    "packages/model/src/schemas/order.ts": PURE,
    "packages/model/src/schemas/orders/line.ts": PURE,
  };
  const CASES = [
    {
      name: "@example/orders",
      dir: "packages/orders",
      config: READS_ON,
      off: withPackages({ "@example/orders": { kind: "domain", domain: { reads: false } } }),
      files: READ_FILES,
      exclude: ["src/repo/orders.ts", "src/repo/stowaway.ts", "src/legacy.ts"],
      glob: "src/reads/**",
      listed: ["src/reads/dashboard.ts", "src/reads/orders/totals.ts"],
      outside: ["src/price.ts", "src/readsx/price.ts", "src/schemas/price.ts"],
    },
    {
      name: "@example/model",
      dir: "packages/model",
      config: SCHEMAS_ON,
      off: withPackages({ "@example/model": { kind: "shared", shared: {} } }),
      files: SCHEMA_FILES,
      exclude: ["src/legacy.ts"],
      glob: "src/schemas/**",
      listed: ["src/schemas/order.ts", "src/schemas/orders/line.ts"],
      outside: ["src/price.ts", "src/schemasx/price.ts", "src/reads/price.ts"],
    },
  ];

  test("a package that turns the directory on leaves it out", async () => {
    for (const { name, config, files, exclude, glob } of CASES) {
      const root = repo({ ...files, "starship.config.ts": config });
      expect(strictEntriesOf(root, new Set([name])), name).toEqual({
        [name]: { exclude: [glob, ...exclude], isStrictKind: true },
      });
      expect(await oracle(root, name), name).toMatchObject({
        exitCode: 0,
        packages: [{ strictOwnership: true, problems: [] }],
      });
    }
  });

  test("off, unset, or undeclared leaves the directory to an oracle", async () => {
    for (const { name, off, files, exclude, listed } of CASES) {
      for (const overrides of [{ "starship.config.ts": off }, {}]) {
        const run = await oracle(repo({ ...files, ...overrides }), name);
        expect(run.exitCode, name).not.toBe(0);
        expect(run.packages[0]?.strictExclude, name).toEqual(exclude);
        const problems = Array.join(run.packages[0]?.problems ?? [], "\n");
        for (const file of listed) {
          expect(problems, name).toContain(file);
        }
      }
    }
  });

  test("the rest of the package still needs an oracle", async () => {
    for (const { name, dir, config, files, outside } of CASES) {
      for (const file of outside) {
        const root = repo({ ...files, "starship.config.ts": config, [`${dir}/${file}`]: PURE });
        const run = await oracle(root, name);
        expect(run.exitCode, file).not.toBe(0);
        expect(run.packages[0]?.problems[0], file).toContain(`no oracle owns ${file}`);
      }
    }
  });

  test("a config that turns either on outside its kind does not load", () => {
    const refused: ReadonlyArray<readonly [WorkspaceDecl, string]> = [
      [{ kind: "shared", domain: { reads: true } }, '"domain" is allowed only on kind "domain"'],
      [{ kind: "domain", shared: { schemas: true } }, '"shared" is allowed only on kind "shared"'],
    ];
    for (const [decl, problem] of refused) {
      const root = repo({ "starship.config.ts": withPackages({ "@example/model": decl }) });
      const loaded = loadStarshipConfig(root);
      expect(Result.isFailure(loaded) ? loaded.failure : "").toContain(
        `"@example/model": ${problem}, not "${decl.kind}"`,
      );
    }
  });

  test("explain kinds prints both modifiers beside the package", () => {
    const root = repo({
      "starship.config.ts": withPackages({
        "@example/orders": { kind: "domain", domain: { reads: true } },
        "@example/model": { kind: "shared", shared: { schemas: true } },
      }),
    });
    const { exitCode, stdout, stderr } = runExplainKinds(root);
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(stdout).toContain(
      '\n  @example/orders (packages/orders): domain {"domain":{"reads":true}}\n',
    );
    expect(stdout).toContain(
      '\n  @example/model (packages/model): shared {"shared":{"schemas":true}}\n',
    );
    expect(stdout).toContain("\n  @example/stripe (packages/stripe): vendor\n");
  });
});

describe("strictPackagesOf for named packages", () => {
  test("gives each package the exclusions of a repository-wide run, with and without git", () => {
    const root = repo();
    const all = {
      "@example/orders": { exclude: ["src/repo/orders.ts", "src/legacy.ts"], isStrictKind: true },
      "@example/refunds": { exclude: ["src/repo/refunds.ts", "src/old/**"], isStrictKind: true },
      "@example/stripe": { exclude: ["src/http/client.ts", "src/legacy.ts"], isStrictKind: true },
      "@example/model": { exclude: ["src/legacy.ts"], isStrictKind: true },
      "@example/http": { exclude: ["src/client.ts"], isStrictKind: false },
    };
    const agrees = (): void => {
      expect(strictEntriesOf(root)).toEqual(all);
      for (const [name, ownership] of Record.toEntries(all)) {
        expect(strictEntriesOf(root, new Set([name]))).toEqual({ [name]: ownership });
      }
      expect(strictEntriesOf(root, new Set(["@example/orders", "@example/http"]))).toEqual({
        "@example/orders": all["@example/orders"],
        "@example/http": all["@example/http"],
      });
      expect(strictEntriesOf(root, new Set(["@example/web", "absent"]))).toEqual({});
    };
    agrees();
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
    agrees();
  });

  test("leaves out a src/http/ file that looks up DNS, and keeps type-only and core files that name node:dns", () => {
    const root = repo({
      "packages/stripe/src/http/dns.ts": DNS_ADAPTER,
      "packages/stripe/src/http/records.ts": DNS_TYPES,
      "packages/stripe/src/verify.ts": DNS_ADAPTER,
      "packages/orders/src/http/dns.ts": DNS_ADAPTER,
    });
    expect(strictEntriesOf(root, new Set(["@example/stripe", "@example/orders"]))).toEqual({
      "@example/stripe": {
        exclude: ["src/http/client.ts", "src/http/dns.ts", "src/legacy.ts"],
        isStrictKind: true,
      },
      "@example/orders": {
        exclude: ["src/http/dns.ts", "src/repo/orders.ts", "src/legacy.ts"],
        isStrictKind: true,
      },
    });
  });

  test("searches for database re-exports only when a named package can hold an adapter", () => {
    const root = repoWhoseDatabaseCannotBeRead();
    expect(() => strictOf(root)).toThrow("ELOOP");
    expect(() => strictOf(root, new Set(["@example/orders"]))).toThrow("ELOOP");
    expect(strictEntriesOf(root, new Set(["@example/model"]))).toEqual({
      "@example/model": { exclude: ["src/legacy.ts"], isStrictKind: true },
    });
  });

  test("still refuses a sunsets ledger it cannot read, whichever package is named", () => {
    const root = repo({ "sunsets.yaml": "- id: [\n" });
    for (const names of [undefined, new Set(["@example/web"]), new Set(["@example/model"])]) {
      const read = strictOf(root, names);
      expect(Result.isFailure(read) ? read.failure : "").toStartWith("sunsets.yaml is invalid");
    }
  });
});

describe("selectedOracleNames", () => {
  test("names the targets, the package that holds the working directory, or no selection for every package", () => {
    const root = repo({
      "packages/model/fixtures/copy/package.json": json({ name: "@example/orders" }),
      "packages/stripe/package.json": json({ name: "@example/stripe", workspaces: ["plugins/*"] }),
    });
    const { workspaces } = discoverWorkspaces(root);
    const names = (cwd: string, ...targets: ReadonlyArray<string>) => {
      const selected = selectedOracleNames({ targets, cwd: join(root, cwd) }, workspaces);
      return selected === undefined ? undefined : [...selected];
    };
    expect(names(".", "@example/model")).toEqual(["@example/model"]);
    expect(names(".", "packages/model/")).toContain("@example/model");
    expect(names("packages/model/src", "../../orders")).toContain("@example/orders");
    expect(names(".", "packages/model/fixtures/copy")).toContain("@example/orders");
    expect(names(".", "absent")).toEqual(["absent"]);
    expect(names("packages/model/src")).toEqual(["@example/model"]);
    expect(names("packages/orders/refunds/src")).toEqual(["@example/refunds"]);
    expect(names(".")).toBeUndefined();
    expect(names("packages")).toBeUndefined();
    expect(names("packages/stripe/src")).toBeUndefined();
    expect(names("packages/model/fixtures/copy")).toBeUndefined();
  });
});

describe("starship oracle for one package", () => {
  test("reads only the package it names, by name, by directory, or by the working directory", async () => {
    const root = repoWhoseDatabaseCannotBeRead();
    const runs = [
      await oracle(root, "@example/model"),
      await oracle(root, "packages/model"),
      await oracle(root, "./packages/model/"),
      await oracle(join(root, "packages/model")),
      await oracle(join(root, "packages/model/src")),
      await oracle(join(root, "packages/orders"), "../model"),
    ];
    for (const run of runs) {
      expect(run).toEqual({ exitCode: 0, packages: [MODEL] });
    }
    const everyPackage = await oracle(root).then(() => "passed", String);
    expect(everyPackage).toContain("ELOOP");
  });

  test("asks for no owner of a DNS lookup in src/http/, and for one of the same lookup in the core", async () => {
    const root = repo({ "packages/stripe/src/http/dns.ts": DNS_ADAPTER });
    expect(await oracle(root, "@example/stripe")).toEqual({
      exitCode: 0,
      packages: [
        {
          name: "@example/stripe",
          strictOwnership: true,
          strictExclude: ["src/http/client.ts", "src/http/dns.ts", "src/legacy.ts"],
          problems: [],
        },
      ],
    });
    const core = repo({ "packages/stripe/src/dns.ts": DNS_ADAPTER });
    const unowned = await oracle(core, "@example/stripe");
    expect(unowned.exitCode).not.toBe(0);
    expect(unowned.packages[0]?.strictExclude).toEqual(["src/http/client.ts", "src/legacy.ts"]);
    expect(unowned.packages[0]?.problems[0]).toContain("no oracle owns src/dns.ts");
  });

  test("checks every package from the workspace root, and reports a target it does not know", async () => {
    const root = repo({ "packages/orders/src/repo/stowaway.ts": DB_ADAPTER });
    const { packages } = await oracle(root);
    expect(packages).toContainEqual(MODEL);
    expect(packages).toContainEqual({
      name: "@example/orders",
      strictOwnership: true,
      strictExclude: ["src/repo/orders.ts", "src/repo/stowaway.ts", "src/legacy.ts"],
      problems: [],
    });
    const unknown = await oracle(root, "@example/absent");
    expect(unknown.exitCode).not.toBe(0);
    expect(unknown.packages[0]?.problems).toEqual([
      '"@example/absent" is neither a package directory nor a workspace package name',
    ]);
  });
});
