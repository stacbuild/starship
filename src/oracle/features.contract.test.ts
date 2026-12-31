import { Array, Function, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OraclePropertyOptions } from "@stacbuild/starship/oracle";
import type { WorkspaceDecl } from "../core/index.ts";
import { compilePolicy, evaluateWorkspaces, Starship } from "../core/index.ts";
import type { GlossaryFeature } from "./features.ts";
import { featureSlug, parseGlossaryFeatures, resolvePackageFeatures } from "./features.ts";
import { constLookupOf, lawFields, oraclePropertyCalls, parseProgram } from "./law-calls.ts";
import type { OracleWorkspaceOption } from "./lint.ts";
import { ORACLE_RULES, oracleRules } from "./lint.ts";
import { siblingLaws } from "./package-laws.ts";
import { clearOraclePluginCaches, oraclePlugin } from "./plugin.ts";
import {
  ADULT,
  adultOracle,
  capture,
  E2E_TIMEOUT_MS,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  clearOraclePluginCaches();
  scratch.dispose();
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const GLOSSARY = lines(
  "# Accounts",
  "",
  "## Terms",
  "",
  "- **Bio:** The text of a profile.",
  "",
  "## Features",
  "",
  "### Bio verification",
  "",
  "A member proves that they own an account.",
  "",
  "### Refunds",
  "",
  "A buyer gets the paid amount back once.",
);

const IMPORT = 'import { oracleProperty } from "@stacbuild/starship/oracle";';

const law = (id: string, feature?: string): string =>
  `oracleProperty({ id: ${json(id)}, owns: ["src/a.ts"], law: ${json({ statement: "It holds.", feature })} });`;

const oracle = (...laws: ReadonlyArray<string>): string => lines(IMPORT, ...laws);

const ACCOUNTS: OracleWorkspaceOption = {
  name: "@acme/accounts",
  dir: "packages/accounts",
  kind: "domain",
};

const BIO = "packages/accounts/src/bio-verification.oracle.test.ts";

const REFUNDS = "packages/accounts/src/refunds.oracle.test.ts";

const CLEAN = {
  "packages/accounts/GLOSSARY.md": GLOSSARY,
  [BIO]: oracle(law("bio-verification.check-and-expire", "bio-verification")),
  [REFUNDS]: oracle(law("refunds.pay-once", "refunds")),
};

function repo(files: Readonly<Record<string, string>>): string {
  const root = scratch.make();
  writeFiles(root, files);
  return root;
}

const lint: {
  (
    file: string,
    workspaces?: ReadonlyArray<OracleWorkspaceOption>,
  ): (root: string) => ReadonlyArray<string>;
  (
    root: string,
    file: string,
    workspaces?: ReadonlyArray<OracleWorkspaceOption>,
  ): ReadonlyArray<string>;
} = Function.dual(
  (args) => typeof args[1] === "string",
  (
    root: string,
    file: string,
    workspaces: ReadonlyArray<OracleWorkspaceOption> = [ACCOUNTS],
  ): ReadonlyArray<string> => {
    const filename = join(root, file);
    const program = parseProgram(filename, readFileSync(filename, "utf8"));
    const rule = oraclePlugin.rules["law-feature"];
    if (rule === undefined || program === undefined) {
      throw new Error(`cannot lint ${file}`);
    }
    const messages: Array<string> = [];
    rule
      .create({
        filename,
        options: [{ root, workspaces }],
        report: ({ message }) => {
          messages.push(
            String.replace(" (run `starship explain oracle/law-feature`)", "")(message),
          );
        },
      })
      .Program?.(program);
    return messages;
  },
);

const KNOWN =
  'packages/accounts/GLOSSARY.md lists the features "bio-verification", "refunds".' as const;

describe("parseGlossaryFeatures", () => {
  test("gives each ### heading of ## Features a slug, a name, a one-paragraph summary, and its line", () => {
    const markdown = Array.join(
      [
        "# Accounts",
        "",
        "```md",
        "## Features",
        "### Fenced",
        "```",
        "",
        "### Before",
        "",
        "Not a feature.",
        "",
        "## FEATURES ##",
        "",
        "An introduction.",
        "",
        "### `Bio` [verification](#bio) ###",
        "A member proves",
        "that they own an account.",
        "",
        "- A detail.",
        "",
        "#### Expiry",
        "",
        "Not a feature either.",
        "",
        "### Refunds",
        "",
        "~~~~md",
        "~~~",
        "### Inside a fence",
        "~~~~",
        "",
        "A buyer gets the money back.",
        "- A list right below.",
        "",
        "## Notes",
        "",
        "### After",
        "",
        "Not a feature.",
      ],
      "\r\n",
    );
    expect(parseGlossaryFeatures(markdown)).toEqual({
      found: true,
      features: [
        {
          slug: "bio-verification",
          name: "Bio verification",
          summary: "A member proves that they own an account.",
          line: 16,
        },
        { slug: "refunds", name: "Refunds", summary: "A buyer gets the money back.", line: 26 },
      ],
      problems: [],
    });
    for (const none of [
      "",
      "# Features\n\n### A\n\nB.\n",
      "```\n## Features\n```\n",
      "##Features",
    ]) {
      expect(parseGlossaryFeatures(none), none).toEqual({
        found: false,
        features: [],
        problems: [],
      });
    }
    expect(parseGlossaryFeatures("## Features\n")).toMatchObject({ found: true, features: [] });
  });

  test("reports a repeated slug, a heading without a slug, and a heading without a summary paragraph", () => {
    const markdown = lines(
      "## Features",
      "### Bio verification",
      "One.",
      "### Bio-Verification!",
      "Two.",
      "###",
      "Three.",
      "### 3D checks",
      "Four.",
      "### List only",
      "",
      "- A list is no paragraph.",
      "### Heading next",
      "#### Detail",
      "Five.",
      "### Last",
    );
    const { features, problems } = parseGlossaryFeatures(markdown);
    expect(Array.map(features, ({ slug }) => slug)).toEqual([
      "bio-verification",
      "list-only",
      "heading-next",
      "last",
    ]);
    expect(problems).toEqual([
      'line 4: "### Bio-Verification!" has the slug "bio-verification", which "### Bio verification" on line 2 already has',
      'line 6: the feature heading "### " gives no slug, because a slug starts with a letter from a to z',
      'line 8: the feature heading "### 3D checks" gives no slug, because a slug starts with a letter from a to z',
      'line 10: "### List only" has no one-sentence summary paragraph below it',
      'line 13: "### Heading next" has no one-sentence summary paragraph below it',
      'line 16: "### Last" has no one-sentence summary paragraph below it',
    ]);
  });

  test("featureSlug is lowercase kebab-case without punctuation, code marks, links, or accents", () => {
    for (const [heading, slug] of [
      ["Bio verification", "bio-verification"],
      ["  Sign-in  &  `sign_out` ", "sign-in-sign-out"],
      ["The [member's](x.md) **café** (v2)", "the-members-cafe-v2"],
      ["!!!", ""],
    ] as const) {
      expect(featureSlug(heading), heading).toBe(slug);
      expect(featureSlug(slug)).toBe(slug);
    }
  });
});

describe("resolvePackageFeatures", () => {
  test("reads the package's own GLOSSARY.md, or that of the workspace featuresFrom names", () => {
    const root = repo({ "GLOSSARY.md": "# Root\n", "packages/accounts/GLOSSARY.md": GLOSSARY });
    const ids = { name: "@acme/ids", dir: "packages/ids", kind: "shared" } as const;
    const workspaces = [ACCOUNTS, ids];
    const own = resolvePackageFeatures(root, ACCOUNTS, workspaces);
    const second: GlossaryFeature | undefined = own.features[1];
    expect(second?.summary).toBe("A buyer gets the paid amount back once.");
    expect(own).toMatchObject({
      ownerDir: "packages/accounts",
      glossaryPath: "packages/accounts/GLOSSARY.md",
      found: true,
      features: [{ slug: "bio-verification" }, { slug: "refunds" }],
      problems: [],
    });
    expect(
      resolvePackageFeatures(root, { ...ids, featuresFrom: ACCOUNTS.name }, workspaces),
    ).toEqual(own);
    expect(resolvePackageFeatures(root, ids, workspaces)).toMatchObject({
      glossaryPath: "packages/ids/GLOSSARY.md",
      found: false,
    });
    expect(resolvePackageFeatures(root, { ...ids, dir: "." }, workspaces)).toMatchObject({
      glossaryPath: "GLOSSARY.md",
      found: false,
    });
    expect(
      resolvePackageFeatures(root, { ...ids, featuresFrom: "@acme/gone" }, workspaces).problems,
    ).toEqual(["@acme/ids has featuresFrom @acme/gone, which is not a declared workspace"]);
  });
});

describe("starship/features-from", () => {
  test("passes a declared source, and rejects the workspace itself, an undeclared one, and a chain", () => {
    const sources: ReadonlyArray<readonly [string | undefined, ReadonlyArray<string>]> = [
      [undefined, []],
      ["@acme/accounts", []],
      ["@acme/ids", ["@acme/ids names itself in featuresFrom"]],
      ["@acme/gone", ["@acme/ids has featuresFrom @acme/gone, which is not a declared workspace"]],
      [
        "@acme/model",
        ["@acme/ids has featuresFrom @acme/model, which has featuresFrom @acme/accounts"],
      ],
    ];
    for (const [featuresFrom, details] of sources) {
      const ids: WorkspaceDecl =
        featuresFrom === undefined ? { kind: "shared" } : { kind: "shared", featuresFrom };
      const policy = compilePolicy(
        Starship.define({
          workspaces: {
            packages: {
              "@acme/accounts": { kind: "domain" },
              "@acme/model": { kind: "shared", featuresFrom: "@acme/accounts" },
              "@acme/ids": ids,
            },
          },
          packs: [Starship.core()],
        }),
        Array.map(["accounts", "model", "ids"], (name) => ({
          name: `@acme/${name}`,
          dir: `packages/${name}`,
        })),
      );
      expect(
        Array.map(evaluateWorkspaces(policy), ({ rule, file, detail }) => [rule, file, detail]),
      ).toEqual(
        Array.map(details, (detail) => [
          "starship/features-from",
          "packages/ids/package.json",
          detail,
        ]),
      );
    }
  });
});

describe("oracle/law-feature", () => {
  test("passes <feature>.oracle.test.ts and <feature>.<part>.oracle.test.ts whose laws share the feature", () => {
    const part = "packages/accounts/src/bio-verification.expiry.oracle.test.ts";
    const root = repo({
      ...CLEAN,
      [part]: oracle(
        'const FEATURE = "bio-verification";',
        'oracleProperty({ id: `${FEATURE}.day-7`, law: { statement: "It holds.", feature: FEATURE } });',
        law("bio-verification.v2", "bio-verification"),
      ),
    });
    for (const file of [BIO, part, REFUNDS]) {
      expect(lint(root, file), file).toEqual([]);
    }
  });

  test("requires law.feature to be static text that names a listed feature, and prints the slugs", () => {
    const root = repo({
      ...CLEAN,
      [BIO]: oracle(
        law("bio-verification.valid", "bio-verification"),
        law("bio-verification.none"),
        law("bio-verification.unknown", "bio"),
        'oracleProperty({ id: "bio-verification.dynamic", law: { statement: "It holds.", feature: process.title } });',
        'oracleProperty({ id: "bio-verification.no-law" });',
      ),
    });
    expect(lint(root, BIO)).toEqual([
      `Law "bio-verification.none" has no law.feature. ${KNOWN}`,
      `Law "bio-verification.unknown" has law.feature "bio", which is not a feature. ${KNOWN}`,
      `Law "bio-verification.dynamic" has a law.feature that is not static text. Write it as a string in this file. ${KNOWN}`,
      `Law "bio-verification.no-law" has no law.feature. ${KNOWN}`,
    ]);
  });

  test("requires law.id to be the feature, a dot, and a lowercase kebab-case slug", () => {
    const root = repo(CLEAN);
    const idFindings = (id: string): ReadonlyArray<string> => {
      writeFiles(root, { [BIO]: oracle(law(id, "bio-verification")) });
      return lint(root, BIO);
    };
    for (const id of ["check-and-expire", "v2", "7-days"]) {
      expect(idFindings(`bio-verification.${id}`), id).toEqual([]);
    }
    for (const [id, fixed] of [
      ["check-and-expire", "bio-verification.check-and-expire"],
      ["other-feature.check-and-expire", "bio-verification.check-and-expire"],
      ["refunds.check-and-expire", "bio-verification.check-and-expire"],
      ["bio-verification.", "bio-verification.<slug>"],
      ["bio-verification", "bio-verification.bio-verification"],
      ["bio-verification-check", "bio-verification.bio-verification-check"],
      ["bio-verification.Check_Expire", "bio-verification.check-expire"],
      ["bio-verification.check.expire", "bio-verification.expire"],
      ["bio-verification.-check", "bio-verification.check"],
      ["accounts/bio-verification.check", "bio-verification.check"],
    ] as const) {
      expect(idFindings(id), id).toEqual([
        `Law id "${id}" is not "bio-verification.<slug>", where <slug> is lowercase kebab-case. Write it as "${fixed}".`,
      ]);
    }
    writeFiles(root, {
      [BIO]: oracle('oracleProperty({ id: process.title, law: { feature: "bio-verification" } });'),
    });
    expect(lint(root, BIO)).toEqual([
      'This law has no static id. Write it as "bio-verification.<slug>" in this file.',
    ]);
  });

  test("requires the file name to start with the feature of its laws and to have at most one part", () => {
    const valid = oracle(law("bio-verification.check", "bio-verification"));
    for (const name of [
      "checks.oracle.test.ts",
      "bio.oracle.test.ts",
      "bio-verification-expiry.oracle.test.ts",
      "bio-verification.expiry.late.oracle.test.ts",
      "bio-verification..oracle.test.ts",
    ]) {
      const file = `packages/accounts/src/${name}`;
      const root = repo({ ...CLEAN, [file]: valid });
      expect(lint(root, file), name).toEqual([
        `An oracle file is named <feature>.oracle.test.ts or <feature>.<part>.oracle.test.ts, such as bio-verification.oracle.test.ts, and ${name} is not. ${KNOWN}`,
      ]);
    }
    const file = "packages/accounts/src/empty.oracle.test.tsx";
    expect(lint(repo({ ...CLEAN, [file]: oracle() }), file)).toEqual([
      `An oracle file is named <feature>.oracle.test.tsx or <feature>.<part>.oracle.test.tsx, and empty.oracle.test.tsx is not. ${KNOWN}`,
    ]);
  });

  test("rejects each law whose feature is not the feature of its file", () => {
    const mixed = oracle(
      law("refunds.pay-once", "refunds"),
      law("bio-verification.check", "bio-verification"),
    );
    const root = repo({ ...CLEAN, [BIO]: mixed });
    expect(lint(root, BIO)).toEqual([
      'Law "refunds.pay-once" has law.feature "refunds", but bio-verification.oracle.test.ts holds the laws of "bio-verification". Move the law to refunds.oracle.test.ts.',
    ]);
    const file = "packages/accounts/src/checks.oracle.test.ts";
    writeFiles(root, { [file]: mixed });
    expect(lint(root, file)).toEqual([
      `An oracle file is named <feature>.oracle.test.ts or <feature>.<part>.oracle.test.ts, such as refunds.oracle.test.ts, and checks.oracle.test.ts is not. ${KNOWN}`,
      'Law "bio-verification.check" has law.feature "bio-verification", but checks.oracle.test.ts holds the laws of "refunds". Move the law to bio-verification.oracle.test.ts.',
    ]);
  });

  test("names the GLOSSARY.md that is missing, lists no feature, or has a problem", () => {
    const path = "packages/accounts/GLOSSARY.md";
    const { [path]: _glossary, ...withoutGlossary } = CLEAN;
    const root = repo(withoutGlossary);
    const format = "`### <Feature Name>` with a one-sentence summary below it";
    expect(lint(root, BIO)).toEqual([
      `${path} does not exist. Its ## Features section lists each feature as ${format}.`,
    ]);
    for (const [glossary, findings] of [
      ["", [`${path} has no ## Features section. List each feature there as ${format}.`]],
      [
        "## Features\n",
        [`The ## Features section of ${path} is empty. List each feature as ${format}.`],
      ],
      [
        `${GLOSSARY}\n### Refunds\n\nTwice.\n`,
        [
          `${path}: line 17: "### Refunds" has the slug "refunds", which "### Refunds" on line 13 already has.`,
        ],
      ],
      [
        String.replace("A member proves that they own an account.\n", "")(GLOSSARY),
        [`${path}: line 9: "### Bio verification" has no one-sentence summary paragraph below it.`],
      ],
    ] as const) {
      writeFiles(root, { [path]: glossary });
      expect(lint(root, BIO), glossary).toEqual([...findings]);
    }
  });

  test("uses the features of the workspace featuresFrom names, and counts its laws for them", () => {
    const ids: OracleWorkspaceOption = {
      name: "@acme/ids",
      dir: "packages/ids",
      kind: "shared",
      featuresFrom: ACCOUNTS.name,
    };
    const workspaces = [ACCOUNTS, ids];
    const inherited = "packages/ids/src/refunds.ids.oracle.test.ts";
    const unused =
      'packages/accounts/GLOSSARY.md:13 lists the feature "### Refunds", but no law has law.feature "refunds". Write its law or delete the feature.';
    const { [REFUNDS]: _refunds, ...withoutRefunds } = CLEAN;
    const root = repo({
      ...withoutRefunds,
      [inherited]: oracle(law("refunds.ids-match", "refunds")),
    });
    expect(lint(root, inherited, workspaces)).toEqual([]);
    expect(lint(root, BIO, workspaces)).toEqual([]);
    clearOraclePluginCaches();
    expect(lint(root, BIO, [ACCOUNTS])).toEqual([unused]);
    writeFiles(root, { [inherited]: oracle(law("other.ids-match", "other")) });
    clearOraclePluginCaches();
    expect(lint(root, inherited, workspaces)).toEqual([
      `Law "other.ids-match" has law.feature "other", which is not a feature. ${KNOWN}`,
    ]);
    expect(lint(root, BIO, workspaces)).toEqual([unused]);
  });

  test("reports a feature without a law on the first oracle file of its package, or on the linted file when the package has none", () => {
    const later = "packages/accounts/src/bio-verification.z.oracle.test.ts";
    const root = repo({
      "packages/accounts/GLOSSARY.md": GLOSSARY,
      [BIO]: oracle(law("bio-verification.check", "bio-verification")),
      [later]: oracle(law("bio-verification.late", "bio-verification")),
    });
    const unused =
      'packages/accounts/GLOSSARY.md:13 lists the feature "### Refunds", but no law has law.feature "refunds". Write its law or delete the feature.';
    expect(lint(root, BIO)).toEqual([unused]);
    expect(lint(root, later)).toEqual([]);

    const inherited = "packages/ids/src/bio-verification.oracle.test.ts";
    const ids: OracleWorkspaceOption = {
      name: "@acme/ids",
      dir: "packages/ids",
      kind: "shared",
      featuresFrom: ACCOUNTS.name,
    };
    const noOracles = repo({
      "packages/accounts/GLOSSARY.md": GLOSSARY,
      [inherited]: oracle(law("bio-verification.check", "bio-verification")),
    });
    expect(lint(noOracles, inherited, [ACCOUNTS, ids])).toEqual([unused]);
  });

  test("skips files outside the workspaces and files that are not oracle files", () => {
    const outside = "tools/checks.oracle.test.ts";
    const contract = "packages/accounts/src/checks.contract.test.ts";
    const root = repo({ ...CLEAN, [outside]: oracle(law("x")), [contract]: oracle(law("x")) });
    expect(lint(root, outside)).toEqual([]);
    expect(lint(root, contract)).toEqual([]);
  });

  test("is off by default, and oracleRules passes it the root and the workspaces with featuresFrom", () => {
    expect(ORACLE_RULES["oracle/law-feature"]).toBe("off");
    expect(oracleRules()["oracle/law-feature"]).toBe("off");
    const workspaces = [{ ...ACCOUNTS, featuresFrom: "@acme/model" }];
    expect(oracleRules({ features: { root: "/repo", workspaces } })["oracle/law-feature"]).toEqual([
      "error",
      { root: "/repo", workspaces },
    ]);
  });
});

const fieldsOf = (...laws: ReadonlyArray<string>) => {
  const program = parseProgram("a.oracle.test.ts", oracle(...laws));
  if (program === undefined) {
    throw new Error("the fixture does not parse");
  }
  return Array.map(oraclePropertyCalls(program), (call) => lawFields(call, constLookupOf(program)));
};

describe("law.feature", () => {
  test("lawFields and siblingLaws read it when it is static, and lawFields fails when it is not", () => {
    expect(fieldsOf(law("a.b", "a"), law("c"))).toEqual([
      Result.succeed({ id: "a.b", statement: "It holds.", limits: undefined, feature: "a" }),
      Result.succeed({ id: "c", statement: "It holds.", limits: undefined, feature: undefined }),
    ]);
    expect(
      fieldsOf(
        'oracleProperty({ id: "a.b", law: { statement: "It holds.", feature: process.title } });',
      ),
    ).toEqual([
      Result.fail('oracleProperty "a.b" has a `law.feature` that is not statically resolvable'),
    ]);
    const root = repo({ "package.json": "{}", "src/a.oracle.test.ts": oracle(law("a.b", "a")) });
    expect(siblingLaws(root, join(root, "src/other.oracle.test.ts"))).toMatchObject([
      { id: "a.b", feature: "a" },
    ]);
  });

  test("type checks in the options of oracleProperty with every type inferred", () => {
    const options = {
      id: "adults.at-eighteen",
      owns: ["src/adult.ts#isAdult"],
      law: {
        feature: "adults",
        statement: "An adult is at least 18.",
        authority: "GLOSSARY.md, Adult",
        limits: "Whole ages.",
      },
      histories: [17, 18],
      model: (age: number) => age >= 18,
      driver: (age, observe) => {
        observe("adult", age >= 18);
      },
      check: () => ({ kind: "pass" }),
      calibrations: [],
    } satisfies OraclePropertyOptions<number, boolean>;
    const { feature, ...plain } = options.law;
    const withoutFeature: OraclePropertyOptions<number, boolean>["law"] = plain;
    expect(feature).toBe("adults");
    expect(withoutFeature.feature).toBeUndefined();
  });

  test(
    "starship oracle runs a law that has it as it runs one without",
    async () => {
      const root = scratch.make();
      const source = adultOracle({ id: "adults.at-eighteen" });
      const pkg = fixturePackage(join(root, "ages"), "@fixture/ages", {
        "src/adult.ts": ADULT,
        "src/adults.oracle.test.ts": String.replace(
          "  law: {\n",
          '  law: {\n    feature: "adults",\n',
        )(source),
      });
      const { io } = capture();
      const [report] = (await run(root, { cwd: pkg, io, seed: "1" })).packages;
      expect(report).toMatchObject({ exitCode: 0, gaps: [] });
    },
    E2E_TIMEOUT_MS,
  );
});

describe("starship lint with Starship.oracle({ features })", () => {
  const STARSHIP = dirname(fileURLToPath(import.meta.resolve("@stacbuild/starship/package.json")));

  const project = (options: string): string => {
    const root = repo({
      "package.json": json({ name: "acme", private: true, workspaces: ["packages/*"] }),
      "tsconfig.json": json({ extends: "@stacbuild/starship/tsconfig.json" }),
      "starship.config.ts": lines(
        'import { Starship } from "@stacbuild/starship";',
        "export default Starship.define({",
        "  workspaces: {",
        "    packages: {",
        '      "@acme/accounts": { kind: "domain" },',
        '      "@acme/ids": { kind: "shared", featuresFrom: "@acme/accounts" },',
        "    },",
        "  },",
        `  packs: [Starship.boundaries(), Starship.oracle(${options})],`,
        "});",
      ),
      "packages/accounts/package.json": json({ name: "@acme/accounts" }),
      "packages/accounts/GLOSSARY.md": GLOSSARY,
      "packages/accounts/src/bio-verification.oracle.test.ts": oracle(
        law("bio-verification.check", "bio-verification"),
      ),
      "packages/ids/package.json": json({ name: "@acme/ids" }),
      "packages/ids/src/refunds.oracle.test.ts": oracle(law("ids-match", "refunds")),
    });
    mkdirSync(join(root, "node_modules/@stacbuild"), { recursive: true });
    symlinkSync(STARSHIP, join(root, "node_modules/@stacbuild/starship"), "dir");
    return root;
  };

  const linted = async (options: string) => {
    const child = Bun.spawn(
      [process.execPath, join(STARSHIP, "src/cli/cli.ts"), "lint", "--format=unix"],
      { cwd: project(options), stdout: "pipe", stderr: "pipe" },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, output: `${stdout}${stderr}` };
  };

  test(
    "reports with features: true through featuresFrom, and stays off when it is false or omitted",
    async () => {
      const [on, off, omitted] = await Promise.all([
        linted("{ features: true }"),
        linted("{ features: false }"),
        linted(""),
      ]);
      expect(on.exitCode).toBe(1);
      expect(on.output).toContain('Law id "ids-match" is not "refunds.<slug>"');
      expect(String.split(on.output, "Law id")).toHaveLength(2);
      expect([off, omitted]).toEqual([
        { exitCode: 0, output: "" },
        { exitCode: 0, output: "" },
      ]);
    },
    E2E_TIMEOUT_MS,
  );
});
