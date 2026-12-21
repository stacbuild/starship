import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  `oracleProperty({ id: ${JSON.stringify(id)}, owns: ${JSON.stringify(owns)}, law: { statement: "For every input, it holds." } });`;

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
  writeFiles(dir, { "package.json": JSON.stringify({ name: "@acme/worker" }), ...files });
  return dir;
}

function findings(dir: string, oracleFile: string): ReadonlyArray<string> {
  const rule = oraclePlugin.rules["no-redundant-callee-law"];
  const path = join(dir, oracleFile);
  const program = parseProgram(path, readFileSync(path, "utf8"));
  if (rule === undefined || program === undefined) {
    throw new Error(`cannot lint ${oracleFile}`);
  }
  const messages: Array<string> = [];
  rule
    .create({ filename: path, report: (report) => messages.push(report.message) })
    .Program?.(program);
  return messages;
}

function flaggedLaws(dir: string, oracleFile: string): ReadonlyArray<string> {
  return findings(dir, oracleFile).map((message) => /^Law "([^"]+)"/.exec(message)?.[1] ?? "");
}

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
      program === undefined ? [] : lawOwnsInProgram(program).map(({ id, owns }) => [id, owns]),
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
      "nested/package.json": JSON.stringify({ name: "@acme/nested" }),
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

  test("stays silent on cross-file callers, whole-file owns, partly covered laws, and mutual recursion", () => {
    const dir = pkg({
      "src/admin-rules.ts": lines(
        "export const approvedNotice = (name: string) => `approved ${name}`;",
        "export const declinedNotice = (name: string) => `declined ${name}`;",
      ),
      "src/admin.ts": lines(
        'import { approvedNotice } from "./admin-rules.ts";',
        "export const approve = (name: string) => approvedNotice(name);",
      ),
      "src/jobs-policy.ts": JOBS_POLICY,
      "src/parity.ts": lines(
        "export const isEven = (n: number): boolean => (n === 0 ? true : isOdd(n - 1));",
        "export const isOdd = (n: number): boolean => (n === 0 ? false : isEven(n - 1));",
      ),
      "src/laws.oracle.test.ts": lines(
        IMPORT,
        law("admin-notices", ["src/admin.ts#approve"]),
        law("approved-notice", ["src/admin-rules.ts#approvedNotice"]),
        law("whole-policy", ["src/jobs-policy.ts"]),
        law("retry-delay", ["src/jobs-policy.ts#retryDelaySeconds"]),
        law("settle-and-read", [
          "src/jobs-policy.ts#isLastTry",
          "src/jobs-policy.ts#readsTicketFairy",
        ]),
        law("even", ["src/parity.ts#isEven"]),
        law("odd", ["src/parity.ts#isOdd"]),
        law("missing", ["src/missing.ts#gone"]),
      ),
    });

    expect(flaggedLaws(dir, "src/laws.oracle.test.ts")).toEqual([]);
  });

  test("ignores names a caller shadows, reads only as a type or a property, or reaches through a wrapping call", () => {
    const dir = pkg({
      "src/fees.ts": lines(
        "export const rate = (amount: number): number => amount / 10;",
        "export const fee = (rate: number): number => rate * 2;",
        "export const describe = (x: Parameters<typeof rate>[0]): string => String(x);",
        "export const label = (o: { rate: number }) => ({ rate: o.rate }).rate;",
        "export const later = (amount: number) => { const rate = (n: number) => n; return rate(amount); };",
        "export const defaulted = (x = rate(1)): number => x;",
        "export const run = wrap(function () { return rate(1); });",
        "function wrap<A>(body: () => A): () => A { return body; }",
      ),
      "src/fees.oracle.test.ts": lines(
        IMPORT,
        law("fee", ["src/fees.ts#fee"]),
        law("describe", ["src/fees.ts#describe"]),
        law("label", ["src/fees.ts#label"]),
        law("later", ["src/fees.ts#later"]),
        law("defaulted", ["src/fees.ts#defaulted"]),
        law("run", ["src/fees.ts#run"]),
        law("rate", ["src/fees.ts#rate"]),
      ),
    });

    expect(flaggedLaws(dir, "src/fees.oracle.test.ts")).toEqual([]);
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
