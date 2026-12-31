import { Array, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DEFAULT_MAX_STATEMENT_CHARS } from "../core/index.ts";
import type { AstNode } from "./ast.ts";
import { lawOwnsInProgram, parseProgram } from "./law-calls.ts";
import { ORACLE_RULES } from "./lint.ts";
import { clearOraclePluginCaches, oraclePlugin } from "./plugin.ts";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  clearOraclePluginCaches();
  scratch.dispose();
});

const IMPORT = 'import { oracleProperty } from "@stacbuild/starship/oracle";';

const law = (id: string, owns: ReadonlyArray<string>): string =>
  `oracleProperty({ id: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(id))}, owns: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(owns))}, law: { statement: "For every input, it holds." } });`;

const JOBS_POLICY = lines(
  "export const STAC_RETRIES = 5;",
  "export const retryDelaySeconds = (attempts: number): number => Math.min(10 * 2 ** (attempts - 1), 300);",
  "export const isLastTry = (attempts: number): boolean => attempts > STAC_RETRIES;",
  "export const settle = (outcome: string, attempts: number) =>",
  '  outcome === "failed"',
  '    ? { kind: "retry", delaySeconds: retryDelaySeconds(attempts), report: isLastTry(attempts) }',
  '    : { kind: "ack", report: outcome === "malformed" };',
  "export const readsTicketFairy = (time: number): boolean => time % 3600000 < 300000;",
);

function pkg(files: Readonly<Record<string, string>>): string {
  const dir = scratch.make();
  writeFiles(dir, {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/worker" }),
    ),
    ...files,
  });
  return dir;
}

type Report = { readonly message: string; readonly node?: unknown };

type LintRun = { readonly program: AstNode; readonly reports: ReadonlyArray<Report> };

function lint(
  dir: string,
  oracleFile: string,
  name: string,
  options?: ReadonlyArray<unknown>,
): LintRun {
  const rule = oraclePlugin.rules[name];
  const path = join(dir, oracleFile);
  const program = parseProgram(path, readFileSync(path, "utf8"));
  if (rule === undefined || program === undefined) {
    throw new Error(`cannot lint ${oracleFile}`);
  }
  const reports: Array<Report> = [];
  const report = (found: Report): void => {
    reports.push(found);
  };
  rule
    .create(
      options === undefined ? { filename: path, report } : { filename: path, options, report },
    )
    .Program?.(program);
  return { program, reports };
}

function findings(
  dir: string,
  oracleFile: string,
  name = "no-redundant-callee-law",
  options?: ReadonlyArray<unknown>,
): ReadonlyArray<string> {
  return Array.map(lint(dir, oracleFile, name, options).reports, ({ message }) => message);
}

function flaggedLaws(dir: string, oracleFile: string): ReadonlyArray<string> {
  return Array.map(
    findings(dir, oracleFile),
    (message) => /^Law "([^"]+)"/.exec(message)?.[1] ?? "",
  );
}

const flaggedWith = (exports: unknown, index = "export {};"): ReadonlyArray<string> => {
  const dir = pkg({
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@acme/worker",
        exports,
      }),
    ),
    "src/index.ts": lines(index),
    "src/barrel.ts": 'export { helper } from "./helper.ts";\n',
    "src/helper.ts": lines(
      "export type Help = string;",
      "export const helper = (n: number) => n + 1;",
    ),
    "src/run.ts": lines(
      'import { helper } from "./helper.ts";',
      "export const run = (n: number) => helper(n);",
    ),
    "src/laws.oracle.test.ts": lines(
      IMPORT,
      law("run", ["src/run.ts#run"]),
      law("helper", ["src/helper.ts"]),
    ),
  });
  return flaggedLaws(dir, "src/laws.oracle.test.ts");
};

describe("oracle/no-redundant-callee-law", () => {
  test("is on by default and reads every law's owns list statically", () => {
    expect(ORACLE_RULES["oracle/no-redundant-callee-law"]).toBe("error");
    const program = parseProgram(
      "x.oracle.test.ts",
      lines(
        IMPORT,
        'const OWNS = ["src/a.ts#a", `src/b.ts#${"b"}`];',
        'oracleProperty({ id: "a", owns: OWNS, law: { statement: "s" } });',
        'oracleProperty({ id: "b", owns: [String(1)], law: { statement: "s" } });',
      ),
    );
    expect(
      program === undefined
        ? []
        : Array.map(lawOwnsInProgram(program), ({ id, owns }) => [id, owns]),
    ).toEqual([
      ["a", ["src/a.ts#a", "src/b.ts#b"]],
      ["b", []],
    ]);
  });

  test("flags each law that owns only helpers another law's function calls in the same file, and names the caller law", () => {
    const dir = pkg({
      "src/jobs-policy.ts": JOBS_POLICY,
      "src/jobs.oracle.test.ts": lines(
        IMPORT,
        law("retry-delay", ["src/jobs-policy.ts#retryDelaySeconds"]),
        law("last-try", ["./src/jobs-policy.ts#isLastTry"]),
        law("settle", ["src/jobs-policy.ts#settle"]),
        law("hourly-read", ["src/jobs-policy.ts#readsTicketFairy"]),
      ),
    });

    const messages = findings(dir, "src/jobs.oracle.test.ts");
    expect(flaggedLaws(dir, "src/jobs.oracle.test.ts")).toEqual(["retry-delay", "last-try"]);
    expect(messages[0]).toContain(
      'src/jobs-policy.ts#retryDelaySeconds is in the call tree of src/jobs-policy.ts#settle, which law "settle" owns',
    );
    expect(messages[0]).toContain('Fold "retry-delay" into "settle"');
    expect(messages[0]).toEndWith("(run `starship explain oracle/no-redundant-callee-law`)");
  });

  test("finds the caller law in another oracle file of the package and judges each file's own laws", () => {
    const dir = pkg({
      "src/jobs-policy.ts": JOBS_POLICY,
      "src/settle.oracle.test.ts": lines(IMPORT, law("settle", ["src/jobs-policy.ts#settle"])),
      "src/retry.oracle.test.ts": lines(
        IMPORT,
        law("retry-delay", ["src/jobs-policy.ts#retryDelaySeconds"]),
      ),
      "nested/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/nested" }),
      ),
      "nested/src/other.oracle.test.ts": lines(
        IMPORT,
        law("nested-settle", ["../src/jobs-policy.ts#settle"]),
      ),
    });

    expect(flaggedLaws(dir, "src/retry.oracle.test.ts")).toEqual(["retry-delay"]);
    expect(flaggedLaws(dir, "src/settle.oracle.test.ts")).toEqual([]);
  });

  test("follows declarations, default exports, shorthand properties, and transitive calls, and names the outermost caller law", () => {
    const dir = pkg({
      "src/host.ts": lines(
        "const base = (): number => 10;",
        "export function envRecord(env: Record<string, string>) { return { ...env, base: base() }; }",
        "export const secretsOf = (env: Record<string, string>) => {",
        "  const record = envRecord(env);",
        "  return { record };",
        "};",
        "export default function host(env: Record<string, string>) {",
        "  return { secrets: secretsOf(env), envRecord };",
        "}",
      ),
      "src/host.oracle.test.ts": lines(
        IMPORT,
        law("config", ["src/host.ts#host"]),
        law("secrets", ["src/host.ts#secretsOf"]),
        law("env-record", ["src/host.ts#envRecord"]),
        law("base", ["src/host.ts#base"]),
      ),
    });

    const messages = findings(dir, "src/host.oracle.test.ts");
    expect(flaggedLaws(dir, "src/host.oracle.test.ts")).toEqual(["secrets", "env-record", "base"]);
    for (const message of messages) {
      expect(message).toContain('which law "config" owns');
    }
  });

  test("follows calls across relative imports, aliases, namespaces, re-exports, classes, and module data", () => {
    const dir = pkg({
      "src/rules.ts": lines(
        "export const partner = (id: string) => `partner ${id}`;",
        "export const notice = (name: string) => `notice ${name}`;",
        "export const rate = (n: number) => n * 2;",
        "export default function plan(n: number) { return n + 1; }",
        "export const unused = (n: number) => n;",
      ),
      "src/index.ts": lines(
        'export * from "./rules.ts";',
        'export { rate as fee } from "./rules.ts";',
      ),
      "src/admin.ts": lines(
        'import plan, { partner as approvalPartner } from "./rules.ts";',
        'import * as Rules from "./index.ts";',
        'import { fee } from "./index.js";',
        'import type { unused } from "./rules.ts";',
        "const TABLE = { double: fee(2) };",
        "export class Admin extends Service()({",
        "  make: gen(function* () { return { approve: (id: string) => approvalPartner(id) }; }),",
        "}) {",
        "  tell(name: string) { return Rules.notice(name); }",
        "}",
        "export const priced = (n: number) => TABLE.double + plan(n);",
        "export type Unused = typeof unused;",
      ),
      "src/admin.oracle.test.ts": lines(
        IMPORT,
        law("admin", ["src/admin.ts#Admin"]),
        law("priced", ["src/admin.ts#priced"]),
      ),
      "src/rules.oracle.test.ts": lines(
        IMPORT,
        law("partner", ["src/rules.ts#partner"]),
        law("notice", ["src/rules.ts#notice"]),
        law("rate", ["src/rules.ts#rate"]),
        law("plan", ["src/rules.ts#plan"]),
        law("unused", ["src/rules.ts#unused"]),
        law("mixed", ["src/rules.ts#partner", "src/rules.ts#unused"]),
      ),
    });

    expect(flaggedLaws(dir, "src/rules.oracle.test.ts")).toEqual([
      "partner",
      "notice",
      "rate",
      "plan",
    ]);
    const messages = findings(dir, "src/rules.oracle.test.ts");
    expect(messages[0]).toContain(
      'src/rules.ts#partner is in the call tree of src/admin.ts#Admin, which law "admin" owns',
    );
    expect(messages[2]).toContain('Fold "rate" into "priced"');
    expect(flaggedLaws(dir, "src/admin.oracle.test.ts")).toEqual([]);
  });

  test("prefers an explicit export over an earlier export star even when the explicit export cannot resolve locally", () => {
    const dir = pkg({
      "src/r.ts": lines(
        "export const rule = (n: number) => n + 1;",
        "export const ext = (n: number) => n + 2;",
        "export const destr = (n: number) => n + 3;",
        "export const Ns = (n: number) => n + 4;",
      ),
      "src/b.ts": "export const x = 1;\n",
      "src/index.ts": lines(
        'export * from "./r.ts";',
        "export const rule = (n: number) => n * 2;",
        'export { ext } from "ext-pkg";',
        "export const { destr } = { destr: (n: number) => n };",
        'export * as Ns from "./b.ts";',
      ),
      "src/caller.ts": lines(
        'import { destr, ext, Ns, rule } from "./index.ts";',
        "export const call = (n: number) => rule(n) + ext(n) + destr(n) + Number(Boolean(Ns));",
      ),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("caller", ["src/caller.ts#call"]),
        law("remote-rule", ["src/r.ts#rule"]),
        law("remote-ext", ["src/r.ts#ext"]),
        law("remote-destr", ["src/r.ts#destr"]),
        law("remote-ns", ["src/r.ts#Ns"]),
        law("local", ["src/index.ts#rule"]),
      ),
    });

    expect(flaggedLaws(dir, "src/laws.oracle.test.ts")).toEqual(["local"]);
  });

  test("treats a whole-file owner as the owner of its functions and the caller of what they reach, and says which owns entries to add", () => {
    const dir = pkg({
      "src/admin-rules.ts": lines(
        "export const approvalPartner = (id: string) => `partner ${id}`;",
      ),
      "src/admin.ts": lines(
        'import { approvalPartner } from "./admin-rules.ts";',
        "export const approve = wrap(function () { return approvalPartner('a'); });",
        "export const local = (n: number) => n;",
        "function wrap<A>(body: () => A): () => A { return body; }",
      ),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("admin", ["./src/admin.ts"]),
        law("partner", ["src/admin-rules.ts#approvalPartner"]),
        law("local", ["src/admin.ts#local"]),
        law("rules-module", ["src/admin-rules.ts"]),
      ),
    });

    expect(flaggedLaws(dir, "src/laws.oracle.test.ts")).toEqual([
      "partner",
      "local",
      "rules-module",
    ]);
    const [, local = ""] = findings(dir, "src/laws.oracle.test.ts");
    expect(local).toContain('src/admin.ts#local is in src/admin.ts, which law "admin" owns whole');
    writeFiles(dir, {
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("admin", ["src/admin.ts"]),
        law("partner", ["src/admin-rules.ts#approvalPartner"]),
      ),
    });
    expect(findings(dir, "src/laws.oracle.test.ts")[0]).toContain(
      'so add src/admin-rules.ts#approvalPartner to the owns list of "admin"',
    );
  });

  test("stays silent on callers outside the package, whole-file callee laws, partly covered laws, and mutual recursion within and across files", () => {
    const dir = pkg({
      "src/jobs-policy.ts": JOBS_POLICY,
      "src/parity.ts": lines(
        "export const isEven = (n: number): boolean => (n === 0 ? true : isOdd(n - 1));",
        "export const isOdd = (n: number): boolean => (n === 0 ? false : isEven(n - 1));",
      ),
      "src/ping.ts": lines(
        'import { pong } from "./pong.ts";',
        "export const ping = (n: number): number => (n === 0 ? 0 : pong(n - 1));",
      ),
      "src/pong.ts": lines(
        'import { ping } from "./ping.ts";',
        "export const pong = (n: number): number => (n === 0 ? 1 : ping(n - 1));",
      ),
      "nested/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/nested" }),
      ),
      "nested/src/host.ts": lines(
        'import { readsTicketFairy } from "../../src/jobs-policy.ts";',
        "export const host = (n: number) => readsTicketFairy(n);",
      ),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("policy-module", ["src/jobs-policy.ts"]),
        law("even", ["src/parity.ts#isEven"]),
        law("odd", ["src/parity.ts#isOdd"]),
        law("ping", ["src/ping.ts"]),
        law("pong", ["src/pong.ts#pong"]),
        law("missing", ["src/missing.ts#gone"]),
      ),
      "partial/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@acme/partial",
        }),
      ),
      "partial/src/jobs-policy.ts": JOBS_POLICY,
      "partial/src/laws.oracle.test.ts": lines(
        IMPORT,
        law("settle", ["src/jobs-policy.ts#settle"]),
        law("try-and-read", ["src/jobs-policy.ts#isLastTry", "src/missing.ts#gone"]),
      ),
      "nested/src/laws.oracle.test.ts": lines(
        IMPORT,
        law("host", ["src/host.ts#host"]),
        law("reads", ["../src/jobs-policy.ts#readsTicketFairy"]),
      ),
    });

    expect(flaggedLaws(dir, "src/laws.oracle.test.ts")).toEqual([]);
    expect(flaggedLaws(dir, "partial/src/laws.oracle.test.ts")).toEqual([]);
    expect(flaggedLaws(dir, "nested/src/laws.oracle.test.ts")).toEqual([]);
  });

  test("flags a whole-file law over an internal file only one other law reaches, across several owns entries of that law", () => {
    const helper = lines(
      "const trimmed = (raw: string) => raw.trim();",
      "export const address = (raw: string) => trimmed(raw).toLowerCase();",
      'export const domain = Effect.fn("domain")(function* (raw: string) { return raw; });',
    );
    const callers = lines(
      'import { address, domain } from "./address.ts";',
      "export const signUp = (raw: string) => address(raw);",
      "export const invite = (raw: string) => domain(raw);",
    );
    const named = pkg({
      "src/address.ts": helper,
      "src/members.ts": callers,
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("members", ["src/members.ts#signUp", "src/members.ts#invite"]),
        law("address", ["src/address.ts"]),
      ),
    });
    const [message = ""] = findings(named, "src/laws.oracle.test.ts");
    expect(flaggedLaws(named, "src/laws.oracle.test.ts")).toEqual(["address"]);
    expect(message).toContain(
      'every function of src/address.ts is in the call tree of src/members.ts#signUp and src/members.ts#invite, no law but "members" reaches it, and package.json exports no part of it',
    );
    expect(message).toContain("already judges these mutants");

    const partly = pkg({
      "src/address.ts": helper,
      "src/members.ts": callers,
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("members", ["src/members.ts#signUp"]),
        law("address", ["src/address.ts"]),
      ),
    });
    expect(flaggedLaws(partly, "src/laws.oracle.test.ts")).toEqual([]);

    const whole = (owns: ReadonlyArray<string>): string =>
      pkg({
        "src/address.ts": helper,
        "src/members.ts": callers,
        "src/laws.oracle.test.ts": lines(
          IMPORT,
          law("members", owns),
          law("address", ["src/address.ts"]),
        ),
      });
    expect(findings(whole(["src/members.ts"]), "src/laws.oracle.test.ts")[0]).toContain(
      'so add src/address.ts to the owns list of "members"',
    );
    expect(
      findings(whole(["src/members.ts", "src/address.ts"]), "src/laws.oracle.test.ts")[0],
    ).not.toContain("so add");
  });

  test("keeps a whole-file law over a file two laws reach, a file that calls back, and a file with functions no caller can own by name", () => {
    const dir = pkg({
      "src/glob.ts": "export const matches = (path: string) => path.length > 0;\n",
      "src/zones.ts": lines(
        'import { matches } from "./glob.ts";',
        "export const zone = (path: string) => matches(path);",
        "export const policy = (path: string) => !matches(path);",
      ),
      "src/ping.ts": lines(
        'import { pong } from "./pong.ts";',
        "export const ping = (n: number): number => (n === 0 ? 0 : pong(n - 1));",
      ),
      "src/pong.ts": lines(
        'import { ping } from "./ping.ts";',
        "export const pong = (n: number): number => (n === 0 ? 1 : ping(n - 1));",
      ),
      "src/table.ts": lines(
        "export const TABLE = { a: () => 1, b: () => 2 };",
        "export const pick = () => 3;",
      ),
      "src/table-user.ts": lines(
        'import { pick, TABLE } from "./table.ts";',
        "export const useTable = () => TABLE.a() + pick();",
      ),
      "src/constants.ts": "export const LIMIT = 3;\n",
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("zone", ["src/zones.ts#zone"]),
        law("policy", ["src/zones.ts#policy"]),
        law("glob", ["src/glob.ts"]),
        law("ping", ["src/ping.ts#ping"]),
        law("pong", ["src/pong.ts"]),
        law("table-user", ["src/table-user.ts#useTable"]),
        law("table", ["src/table.ts"]),
        law("constants", ["src/constants.ts"]),
        law("missing", ["src/missing.ts"]),
      ),
    });
    expect(flaggedLaws(dir, "src/laws.oracle.test.ts")).toEqual([]);
  });

  test("keeps a whole-file law over a file package.json exports directly, by pattern, by condition, or through a re-export", () => {
    const index = { ".": "./src/index.ts" };

    expect(flaggedWith(undefined)).toEqual(["helper"]);
    expect(flaggedWith(index)).toEqual(["helper"]);
    expect(flaggedWith({ ...index, "./run": "./src/run.ts" })).toEqual(["helper"]);
    expect(flaggedWith(index, 'export type { Help } from "./helper.ts";')).toEqual(["helper"]);
    expect(flaggedWith(index, 'export { type Help } from "./helper.ts";')).toEqual(["helper"]);

    expect(flaggedWith("./src/helper.ts")).toEqual([]);
    expect(flaggedWith({ ...index, "./helper": { import: ["./src/helper.ts"] } })).toEqual([]);
    expect(flaggedWith({ ...index, "./*": "./src/*.ts" })).toEqual([]);
    expect(flaggedWith(index, 'export * from "./barrel.ts";')).toEqual([]);
    expect(flaggedWith(index, 'export * as Help from "./helper.ts";')).toEqual([]);
    expect(
      flaggedWith(index, 'import { helper } from "./barrel.ts";\nexport { helper as assist };'),
    ).toEqual([]);
  });

  test("ignores names a caller shadows, reads only as a type or a property, or keeps inside object-literal methods", () => {
    const dir = pkg({
      "src/fees.ts": lines(
        "export const rate = (amount: number): number => amount / 10;",
        "export const fee = (rate: number): number => rate * 2;",
        "export const describe = (x: Parameters<typeof rate>[0]): string => String(x);",
        "export const label = (o: { rate: number }) => ({ rate: o.rate }).rate;",
        "export const later = (amount: number) => { const rate = (n: number) => n; return rate(amount); };",
        "export const defaulted = (x = rate(1)): number => x;",
        "export const TABLE = {",
        "  a: () => rate(1),",
        "  b() { return rate(2); },",
        "  get c() { return rate(3); },",
        "};",
      ),
      "src/fees.oracle.test.ts": lines(
        IMPORT,
        law("fee", ["src/fees.ts#fee"]),
        law("describe", ["src/fees.ts#describe"]),
        law("label", ["src/fees.ts#label"]),
        law("later", ["src/fees.ts#later"]),
        law("defaulted", ["src/fees.ts#defaulted"]),
        law("table", ["src/fees.ts#TABLE"]),
        law("rate", ["src/fees.ts#rate"]),
      ),
    });

    expect(flaggedLaws(dir, "src/fees.oracle.test.ts")).toEqual([]);
  });

  test("follows calls inside Effect.fn, Effect.fnUntraced, Effect.gen, and other HOF wrappers while keeping object-literal methods isolated", () => {
    const dir = pkg({
      "src/helpers.ts": lines(
        "export const prepareCapture = (raw: string) => raw.trim();",
        "export const decodeBase64 = (text: string) => text;",
        "export const checkUntraced = (text: string) => text.length > 0;",
        "export const buildService = (text: string) => text.toUpperCase();",
        "export const wrappedHelper = (n: number) => n * 2;",
        "export const tableOnly = (n: number) => n + 1;",
      ),
      "src/inbox.ts": lines(
        'import { buildService, checkUntraced, decodeBase64, prepareCapture, tableOnly, wrappedHelper } from "./helpers.ts";',
        "declare const Effect: { fn: (name: string) => <A>(f: A) => A; fnUntraced: <A>(f: A) => A; gen: <A>(f: A) => A };",
        "function wrap<A>(body: () => A): () => A { return body; }",
        'export const capture = Effect.fn("library.capture")(function* (input: string) {',
        "  const prepared = prepareCapture(input);",
        "  return decodeBase64(prepared);",
        "});",
        "export const fast = Effect.fnUntraced(function* (input: string) {",
        "  return checkUntraced(input);",
        "});",
        "export const service = Effect.gen(function* () {",
        "  return { run: (input: string) => buildService(input) };",
        "});",
        "export const wrapped = wrap(function () { return wrappedHelper(1); });",
        "export const TABLE = {",
        "  a: () => tableOnly(1),",
        "  b() { return tableOnly(2); },",
        "};",
      ),
      "src/inbox.oracle.test.ts": lines(
        IMPORT,
        law("capture", ["src/inbox.ts#capture"]),
        law("fast", ["src/inbox.ts#fast"]),
        law("service", ["src/inbox.ts#service"]),
        law("wrapped", ["src/inbox.ts#wrapped"]),
        law("table", ["src/inbox.ts#TABLE"]),
        law("prepare", ["src/helpers.ts#prepareCapture"]),
        law("decode", ["src/helpers.ts#decodeBase64"]),
        law("untraced", ["src/helpers.ts#checkUntraced"]),
        law("build", ["src/helpers.ts#buildService"]),
        law("wrapped-helper", ["src/helpers.ts#wrappedHelper"]),
        law("table-only", ["src/helpers.ts#tableOnly"]),
      ),
    });

    expect(flaggedLaws(dir, "src/inbox.oracle.test.ts")).toEqual([
      "prepare",
      "decode",
      "untraced",
      "build",
      "wrapped-helper",
    ]);
  });

  test("leaves files that are not oracle files, or sit outside a package, alone", () => {
    const dir = pkg({
      "src/jobs-policy.ts": JOBS_POLICY,
      "src/jobs.contract.test.ts": lines(
        IMPORT,
        law("retry-delay", ["src/jobs-policy.ts#retryDelaySeconds"]),
        law("settle", ["src/jobs-policy.ts#settle"]),
      ),
    });
    expect(findings(dir, "src/jobs.contract.test.ts")).toEqual([]);

    const loose = scratch.make();
    writeFiles(loose, {
      "src/jobs-policy.ts": JOBS_POLICY,
      "src/jobs.oracle.test.ts": lines(
        IMPORT,
        law("retry-delay", ["src/jobs-policy.ts#retryDelaySeconds"]),
        law("settle", ["src/jobs-policy.ts#settle"]),
      ),
    });
    expect(findings(loose, "src/jobs.oracle.test.ts")).toEqual([]);
  });
});

const LIMIT = DEFAULT_MAX_STATEMENT_CHARS - 50;

const HALF = LIMIT / 2;

type SprawlLaw = {
  readonly owns: ReadonlyArray<string>;
  readonly length: number;
  readonly driver?: string;
  readonly feature?: string;
};

const sized = (id: string, { owns, length, driver, feature }: SprawlLaw): string =>
  `oracleProperty({ id: "${id}", owns: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(owns))}, ${driver === undefined ? "" : `driver: ${driver}, `}law: { statement: "${String.repeat(length)("s")}"${feature === undefined ? "" : `, feature: "${feature}"`} } });`;

const moduleOf = (count: number): string =>
  lines(
    ...globalThis.Array.from(
      { length: count },
      (_, index) => `export const f${index} = () => ${index};\n`,
    ),
  );

const tokenLaws = (count: number, second: number): string =>
  pkg({
    "src/tokens.ts": moduleOf(count),
    "src/other.ts": moduleOf(3),
    "src/a.oracle.test.ts": lines(
      IMPORT,
      sized("hash", { owns: ["src/tokens.ts#f0", "src/tokens.ts#f1"], length: 500 }),
    ),
    "src/b.oracle.test.ts": lines(
      IMPORT,
      sized("code", { owns: ["src/tokens.ts"], length: second }),
      sized("both", { owns: ["src/tokens.ts", "src/other.ts"], length: LIMIT }),
      sized("other", { owns: ["src/other.ts#f0"], length: 10 }),
    ),
  });

const sprawl = (
  dir: string,
  file: string,
  options?: ReadonlyArray<unknown>,
): ReadonlyArray<string> => findings(dir, file, "no-sibling-law-sprawl", options);

const flagged = (
  dir: string,
  file: string,
  options?: ReadonlyArray<unknown>,
): ReadonlyArray<string> => {
  const { program, reports } = lint(dir, file, "no-sibling-law-sprawl", options);
  const laws = lawOwnsInProgram(program);
  return Array.flatMap(reports, ({ node }) =>
    Array.flatMap(laws, (law) => (law.node === node ? [law.id] : [])),
  );
};

const harness = (sizes: ReadonlyArray<number>, driver = "drive"): string =>
  pkg({
    "src/a.ts": moduleOf(200),
    "src/b.ts": moduleOf(200),
    "src/laws.oracle.test.ts": lines(
      IMPORT,
      "const drive = async () => undefined;",
      ...Array.map(sizes, (length, index) =>
        sized(`law-${index}`, {
          owns: index % 2 === 0 ? ["src/a.ts", "src/b.ts#f1"] : ["./src/b.ts#f1", "src/a.ts"],
          length,
          driver,
        }),
      ),
    ),
  });

const as = (kind: string, root: string, dir = "."): ReadonlyArray<unknown> => [
  { root, workspaces: [{ name: "@acme/worker", dir, kind }] },
];

const halves = (length: number, first = "", second = ""): ReadonlyArray<string> =>
  flagged(
    pkg({
      "src/flow.ts": moduleOf(201),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        sized("first-half", { owns: [`src/flow.ts${first}`], length }),
        sized("second-half", { owns: [`src/flow.ts${second}`], length }),
      ),
    }),
    "src/laws.oracle.test.ts",
  );

const pair = (first: string, second: string): ReadonlyArray<string> =>
  flagged(
    pkg({
      "src/flow.ts": moduleOf(100),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        sized("first", { owns: [first], length: 20 }),
        sized("second", { owns: [second], length: 10 }),
      ),
    }),
    "src/laws.oracle.test.ts",
  );

const siblings = (
  count: number,
  sizes: readonly [number, number],
  extra: ReadonlyArray<string> = [],
): string =>
  pkg({
    "src/team.ts": moduleOf(count),
    "src/shared.ts": moduleOf(100),
    "src/a.oracle.test.ts": lines(
      IMPORT,
      sized("invite", { owns: ["src/team.ts#f1", ...extra], length: sizes[0] }),
    ),
    "src/b.oracle.test.ts": lines(
      IMPORT,
      sized("remove", {
        owns: ["src/team.ts#f2", "src/team.ts#f3", ...extra],
        length: sizes[1],
      }),
    ),
  });

const flaggedInBoth = (dir: string, options?: ReadonlyArray<unknown>): ReadonlyArray<string> => [
  ...flagged(dir, "src/a.oracle.test.ts", options),
  ...flagged(dir, "src/b.oracle.test.ts", options),
];

const flaggedPair = (
  [first, second]: readonly [string, string],
  owns: readonly [string, string],
): ReadonlyArray<string> =>
  flaggedInBoth(
    pkg({
      "src/team.ts": moduleOf(100),
      "src/a.oracle.test.ts": lines(
        IMPORT,
        sized("invite", { owns: [owns[0]], length: 20, feature: first }),
      ),
      "src/b.oracle.test.ts": lines(
        IMPORT,
        sized("remove", { owns: [owns[1]], length: 10, feature: second }),
      ),
    }),
  );

describe("oracle/no-sibling-law-sprawl", () => {
  test("is on by default and flags laws of one file that share owns and driver when more than 3 do or two short ones fit one law", () => {
    expect(ORACLE_RULES["oracle/no-sibling-law-sprawl"]).toBe("error");
    expect(flagged(harness([HALF, LIMIT, HALF]), "src/laws.oracle.test.ts")).toEqual(["law-2"]);
    expect(flagged(harness([LIMIT, LIMIT - 100, 100]), "src/laws.oracle.test.ts")).toEqual([
      "law-2",
    ]);
    expect(flagged(harness([HALF + 1, LIMIT, HALF]), "src/laws.oracle.test.ts")).toEqual([]);
    expect(
      flagged(harness([200, 200]), "src/laws.oracle.test.ts", [{ maxCombinedChars: 350 }]),
    ).toEqual([]);
    expect(
      flagged(harness([150, 200]), "src/laws.oracle.test.ts", [{ maxCombinedChars: 350 }]),
    ).toEqual(["law-0"]);
    const fourShort = harness([100, 100, 100, 100]);
    expect(flagged(fourShort, "src/laws.oracle.test.ts")).toEqual(["law-1", "law-2", "law-3"]);
    const fourLong = harness([700, 700, 700, 700]);
    const longMessages = sprawl(fourLong, "src/laws.oracle.test.ts");
    expect(longMessages).toHaveLength(3);
    expect(longMessages[0]).toContain("more than 3 laws run one harness");
    expect(longMessages[0]).toContain("Give distinct workflows their own driver or owns list");
    expect(longMessages[0]).toEndWith("(run `starship explain oracle/no-sibling-law-sprawl`)");
    expect(flagged(harness([10, 10], "async (h) => h.run()"), "src/laws.oracle.test.ts")).toEqual([
      "law-1",
    ]);
  });

  test("keeps laws with another driver, another owns set, no driver, or no static statement apart", () => {
    const dir = pkg({
      "src/a.ts": moduleOf(200),
      "src/b.ts": moduleOf(200),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        "const drive = async () => undefined;",
        "const other = async () => undefined;",
        sized("first", { owns: ["src/a.ts", "src/b.ts"], length: HALF + 1, driver: "drive" }),
        sized("driver", { owns: ["src/a.ts", "src/b.ts"], length: HALF + 1, driver: "other" }),
        sized("inline", {
          owns: ["src/a.ts", "src/b.ts"],
          length: HALF + 1,
          driver: "async () => 1",
        }),
        sized("owns", { owns: ["src/a.ts"], length: HALF + 1, driver: "drive" }),
        sized("bare", { owns: ["src/a.ts", "src/b.ts"], length: HALF + 1 }),
        'oracleProperty({ id: "opaque", owns: ["src/a.ts", "src/b.ts"], driver: drive, law: { statement: make() } });',
      ),
    });
    expect(flagged(dir, "src/laws.oracle.test.ts")).toEqual([]);
  });

  test("flags laws in any oracle file of the package that own only one module of at most 200 non-blank lines", () => {
    const small = tokenLaws(200, LIMIT - 500);
    expect(flagged(small, "src/a.oracle.test.ts")).toEqual(["hash"]);
    expect(flagged(small, "src/b.oracle.test.ts")).toEqual([]);
    expect(sprawl(small, "src/a.oracle.test.ts")[0]).toContain(
      'Law "hash" owns only src/tokens.ts#f0, src/tokens.ts#f1 (a module of 200 non-blank lines), which laws "code", "both" already own',
    );
    expect(flagged(tokenLaws(200, LIMIT - 499), "src/a.oracle.test.ts")).toEqual([]);
    expect(flagged(small, "src/a.oracle.test.ts", [{ maxCombinedChars: LIMIT - 1 }])).toEqual([]);
  });

  test("compares laws of sibling files only inside one law.feature", () => {
    for (const owns of [
      ["src/team.ts", "src/team.ts"],
      ["src/team.ts", "src/team.ts#f2"],
      ["src/team.ts#f1", "src/team.ts#f2"],
    ] as const) {
      expect(flaggedPair(["invites", "invites"], owns)).toEqual(["remove"]);
      expect(flaggedPair(["invites", "removals"], owns)).toEqual([]);
    }
  });

  test("flags a law whose files other laws own, across subsets, exact duplicates, and several owners", () => {
    const small = {
      "src/fees.ts": moduleOf(90),
      "src/rates.ts": moduleOf(90),
      "src/flow.ts": moduleOf(260),
      "src/port.ts":
        'import { Context } from "effect"; export class Bank extends Context.Service<Bank, { readonly id: string }>()("@acme/Bank") {}',
    };
    const subset = pkg({
      ...small,
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        sized("flow", { owns: ["src/flow.ts", "src/fees.ts"], length: 500 }),
        sized("fees", { owns: ["src/fees.ts#f1", "src/port.ts"], length: 200 }),
      ),
    });
    expect(flagged(subset, "src/laws.oracle.test.ts")).toEqual(["fees"]);
    expect(sprawl(subset, "src/laws.oracle.test.ts")[0]).toContain(
      'Law "fees" owns only src/fees.ts#f1 (a module of 90 non-blank lines), which law "flow" already owns',
    );

    const ghost = pkg({
      ...small,
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        sized("fees", { owns: ["src/fees.ts"], length: HALF + 125 }),
        sized("rates", { owns: ["src/rates.ts"], length: HALF + 115 }),
        sized("ghost", { owns: ["src/rates.ts", "src/fees.ts"], length: 60 }),
      ),
    });
    expect(flagged(ghost, "src/laws.oracle.test.ts")).toEqual(["rates"]);

    const several = pkg({
      ...small,
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        sized("flow", { owns: ["src/flow.ts", "src/fees.ts"], length: 600 }),
        sized("rates", { owns: ["src/flow.ts", "src/rates.ts"], length: 600 }),
        sized("ghost", { owns: ["src/rates.ts", "src/fees.ts"], length: 100 }),
      ),
    });
    expect(flagged(several, "src/laws.oracle.test.ts")).toEqual(["ghost"]);
    expect(sprawl(several, "src/laws.oracle.test.ts")[0]).toContain(
      'which laws "flow", "rates" already own',
    );

    expect(halves(HALF + 1)).toEqual([]);
    expect(halves(HALF)).toEqual(["second-half"]);
    expect(halves(HALF, "#f1", "#f1")).toEqual(["second-half"]);
    expect(halves(10, "#f1", "#f2")).toEqual([]);

    const large = pkg({
      "src/flow.ts": moduleOf(201),
      "src/other.ts": moduleOf(100),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        sized("part", { owns: ["src/flow.ts"], length: 100 }),
        sized("whole", { owns: ["src/flow.ts", "src/other.ts"], length: 100 }),
      ),
    });
    expect(flagged(large, "src/laws.oracle.test.ts")).toEqual([]);
  });

  test("compares owned functions, where a whole file covers each of them and disjoint ones of a small file fold", () => {
    expect(pair("src/flow.ts#f1", "src/flow.ts#f2")).toEqual(["second"]);
    expect(pair("src/flow.ts#f1", "src/flow.ts#f10")).toEqual(["second"]);
    expect(pair("src/flow.ts", "src/flow.ts#f2")).toEqual(["second"]);
    expect(pair("src/flow.ts#f2", "src/flow.ts")).toEqual(["first"]);
    expect(pair("src/flow.ts#f2", "src/flow.ts#f2")).toEqual(["second"]);
  });

  describe("laws that own only one same symbol", () => {
    const ADD = "src/concert-addition.ts#addConcert";
    const LONG = LIMIT;
    const LAWS = ["added", "refused", "repeated", "sold-out"] as const;
    const concerts = (
      owns: ReadonlyArray<ReadonlyArray<string>>,
      features: ReadonlyArray<string> = [],
      length = LONG,
    ): string =>
      pkg({
        "src/concert-addition.ts": lines(
          moduleOf(201),
          "export const addConcert = () => 1;",
          "export type Added = number;",
        ),
        "src/helper.ts": moduleOf(100),
        ...Record.fromEntries(
          Array.map(
            owns,
            (entries, index) =>
              [
                `src/${LAWS[index] ?? ""}.oracle.test.ts`,
                lines(
                  IMPORT,
                  sized(LAWS[index] ?? "", {
                    owns: entries,
                    length,
                    feature: features[index] ?? "concerts",
                  }),
                ),
              ] as const,
          ),
        ),
      });
    const flaggedFiles = (dir: string, count: number = LAWS.length): ReadonlyArray<string> =>
      Array.flatMap(LAWS.slice(0, count), (id) => flagged(dir, `src/${id}.oracle.test.ts`));

    test("are flagged in every oracle file from the fourth law of a feature on, however long they are", () => {
      const four = concerts([[ADD], [`./${ADD}`], [ADD, ADD], [ADD]]);
      expect(flaggedFiles(four)).toEqual([...LAWS]);
      for (const id of LAWS) {
        const [message = "", ...rest] = sprawl(four, `src/${id}.oracle.test.ts`);
        expect(rest).toEqual([]);
        expect(message).toContain(
          'Laws "added", "refused", "repeated", "sold-out" each own only src/concert-addition.ts#addConcert: 4 laws of feature "concerts" own that one symbol, and the limit is 3. Consolidate the laws that state one capability',
        );
        expect(message).not.toMatch(/fold "/i);
      }
      const short = concerts([[ADD], [ADD], [ADD], [ADD]], [], 100);
      expect(flaggedFiles(short)).toEqual([...LAWS]);
      expect(sprawl(short, "src/refused.oracle.test.ts")[0]).toContain("own that one symbol");
    });

    test("pass with three laws, with two features, and with a second owned entry", () => {
      expect(flaggedFiles(concerts([[ADD], [ADD], [ADD]]), 3)).toEqual([]);
      expect(
        flaggedFiles(
          concerts([[ADD], [ADD], [ADD], [ADD]], ["concerts", "concerts", "concerts", "tickets"]),
        ),
      ).toEqual([]);
      expect(
        flaggedFiles(
          concerts(
            Array.map([0, 1, 2, 3], (index) => [
              `src/concert-addition.ts#f${index}`,
              "src/helper.ts#f1",
            ]),
          ),
        ),
      ).toEqual([]);
      expect(
        flaggedFiles(concerts([[ADD], [ADD], [ADD], [ADD, "src/concert-addition.ts#Added"]])),
      ).toEqual([]);
      expect(
        flaggedFiles(
          concerts(Array.map([0, 1, 2, 3], (index) => [`src/concert-addition.ts#f${index}`])),
        ),
      ).toEqual([]);
      expect(
        flaggedFiles(concerts(Array.map([0, 1, 2, 3], () => ["src/concert-addition.ts"]))),
      ).toEqual([]);
    });
  });

  describe("laws over disjoint functions of one file", () => {
    test("fold when the file has at most 200 non-blank lines and the statements fit", () => {
      const small = siblings(123, [400, 420]);
      expect(flagged(small, "src/a.oracle.test.ts")).toEqual(["invite"]);
      expect(flagged(small, "src/b.oracle.test.ts")).toEqual([]);
      expect(sprawl(small, "src/a.oracle.test.ts")[0]).toContain(
        `Laws "invite", "remove" each own only code of src/team.ts, a module of 123 non-blank lines, and at least two of these laws take 820 characters combined, within the ${LIMIT} one readable law holds. Consolidate the laws that state one capability`,
      );
      expect(flagged(siblings(196, [500, 502]), "src/a.oracle.test.ts")).toEqual(["invite"]);
      expect(flagged(siblings(200, [HALF, HALF]), "src/a.oracle.test.ts")).toEqual(["invite"]);
    });

    test("stay apart in a larger file, over the character limit, or across several files", () => {
      expect(flaggedInBoth(siblings(201, [400, 420]))).toEqual([]);
      expect(flaggedInBoth(siblings(200, [HALF, HALF + 1]))).toEqual([]);
      expect(flaggedInBoth(siblings(123, [400, 420]), [{ maxCombinedChars: 819 }])).toEqual([]);
      expect(flaggedInBoth(siblings(123, [400, 420], ["src/shared.ts#f1"]))).toEqual([]);
    });

    test("fold into the law that owns the whole file, never the other way", () => {
      const dir = pkg({
        "src/team.ts": moduleOf(150),
        "src/laws.oracle.test.ts": lines(
          IMPORT,
          sized("team", { owns: ["src/team.ts"], length: 300 }),
          sized("invite", { owns: ["src/team.ts#f1", "src/team.ts#f2"], length: 500 }),
        ),
      });
      expect(flagged(dir, "src/laws.oracle.test.ts")).toEqual(["invite"]);
    });
  });

  test("never proposes folds that together exceed the statement limit", () => {
    const dir = pkg({
      "src/fees.ts": moduleOf(100),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        ...Array.map([300, 300, 300, 300], (length, index) =>
          sized(`law-${index}`, { owns: ["src/fees.ts"], length }),
        ),
      ),
    });
    expect(flagged(dir, "src/laws.oracle.test.ts", [{ maxCombinedChars: 1050 }])).toEqual([
      "law-2",
      "law-3",
    ]);
  });

  describe("micro-laws", () => {
    const PORT =
      'import { Context } from "effect"; export class Bank extends Context.Service<Bank, { readonly id: string }>()("@acme/Bank") {}';
    const micro = (
      owns: ReadonlyArray<ReadonlyArray<string>>,
      files: Readonly<Record<string, string>> = {},
    ): string =>
      pkg({
        "src/a.ts": moduleOf(30),
        "src/b.ts": moduleOf(40),
        "src/c.ts": moduleOf(70),
        "src/d.ts": moduleOf(20),
        "src/e.ts": moduleOf(1),
        "src/port.ts": PORT,
        ...files,
        "src/laws.oracle.test.ts": lines(
          IMPORT,
          ...Array.map(owns, (entries, index) =>
            sized(`law-${index}`, { owns: entries, length: 700 }),
          ),
        ),
      });
    const verdict = (
      kind: string,
      owns: ReadonlyArray<ReadonlyArray<string>>,
    ): ReadonlyArray<string> => {
      const dir = micro(owns);
      return flagged(dir, "src/laws.oracle.test.ts", as(kind, dir));
    };

    test("flags the third micro-law in a domain package and none in a shared one without features", () => {
      const three = [["src/a.ts"], ["src/b.ts"], ["src/d.ts"]];
      expect(verdict("domain", three)).toEqual(["law-0", "law-2"]);
      expect(verdict("domain", three.slice(0, 2))).toEqual([]);
      expect(verdict("shared", three)).toEqual([]);
      expect(flagged(micro(three), "src/laws.oracle.test.ts")).toHaveLength(2);
      expect(flagged(micro(three.slice(0, 2)), "src/laws.oracle.test.ts")).toEqual([]);
    });

    test("adds up every owned file, so two tiny files or a port file hide nothing", () => {
      const padded = [["src/a.ts", "src/e.ts"], ["src/c.ts", "src/port.ts"], ["src/d.ts"]];
      expect(verdict("domain", padded)).toEqual(["law-0", "law-2"]);
      expect(
        verdict("domain", [["src/a.ts", "src/b.ts", "src/e.ts"], ["src/c.ts"], ["src/d.ts"]]),
      ).toEqual([]);
    });

    test("passes one cohesive law over small helpers", () => {
      expect(verdict("domain", [["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]])).toEqual([]);
      expect(verdict("domain", [["src/a.ts", "src/b.ts"]])).toEqual([]);
    });

    test("counts per module directory only when the package is the whole repository", () => {
      const spread = micro([["src/x/a.ts"], ["src/x/b.ts"], ["src/y/c.ts"]], {
        "src/x/a.ts": moduleOf(10),
        "src/x/b.ts": moduleOf(11),
        "src/y/c.ts": moduleOf(12),
      });
      const parent = join(spread, "..");
      expect(flagged(spread, "src/laws.oracle.test.ts", as("domain", spread))).toEqual([]);
      const crowded = micro([["src/x/a.ts"], ["src/x/b.ts"], ["src/x/c.ts"], ["src/y/d.ts"]], {
        "src/x/a.ts": moduleOf(10),
        "src/x/b.ts": moduleOf(11),
        "src/x/c.ts": moduleOf(12),
        "src/y/d.ts": moduleOf(13),
      });
      expect(flagged(crowded, "src/laws.oracle.test.ts", as("domain", crowded))).toEqual([
        "law-0",
        "law-1",
      ]);
      expect(
        flagged(spread, "src/laws.oracle.test.ts", as("domain", parent, basename(spread))),
      ).toEqual(["law-0", "law-1"]);
    });
  });
});
