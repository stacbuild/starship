import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Result } from "effect";
import { decodeLintReport, ruleIdOf } from "./report.ts";
import { LINT_FLAGS } from "./runner.ts";

const DEFAULT_CONFIG = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/lint/default-config"),
);
const dirs: Array<string> = [];

function project(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-lint-report-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("bun lint JSON report", () => {
  test("decodes the report bun lint writes and names each finding's Starship rule id", async () => {
    const dir = project({
      "oxlint.config.ts": `export { default } from ${JSON.stringify(DEFAULT_CONFIG)};\n`,
      "tsconfig.json": JSON.stringify({ compilerOptions: { lib: ["es2024"], strict: true } }),
      "a.test.ts": "export const timer = setTimeout(() => undefined, 10);\n",
      "b.ts": "debugger;\nexport const b = 1;\n",
      "c.ts": "const = ;\n",
    });
    const output = join(dir, "report.json");
    const lint = Bun.spawn(
      [process.execPath, "lint", ...LINT_FLAGS, "--format=json", `--output-file=${output}`, "."],
      { cwd: dir, stdout: "pipe", stderr: "ignore" },
    );
    const [stdout, exitCode] = await Promise.all([new Response(lint.stdout).text(), lint.exited]);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    const report = Result.getOrThrow(decodeLintReport(readFileSync(output, "utf8")));
    const found = report.diagnostics.map((diagnostic) => [
      diagnostic.filename,
      ruleIdOf(diagnostic.code, diagnostic.message),
    ]);
    expect(found).toContainEqual(["a.test.ts", "starship/no-real-timers-in-tests"]);
    expect(found).toContainEqual(["b.ts", "no-debugger"]);
    expect(found).toContainEqual(["c.ts", "starship/lint-run"]);
    expect(report.diagnostics.every(({ severity }) => severity === "error")).toBe(true);
    expect(report.diagnostics.find(({ filename }) => filename === "b.ts")?.labels).toEqual([
      { span: { line: 1, column: 1 } },
    ]);
  });

  test("takes the last explain pointer, so a guard note after it and a core id behind a lint code both resolve", () => {
    expect(
      ruleIdOf(
        "starship(boundary-imports)",
        "@acme/model imports @acme/db [care] Move the code down. (run `starship explain starship/kind-matrix`) Oracles guard this module: move it and run `starship check`.",
      ),
    ).toBe("starship/kind-matrix");
    expect(
      ruleIdOf("starship(x)", "a (run `starship explain a/b`) b (run `starship explain c/d`)"),
    ).toBe("c/d");
  });

  test("normalizes a lint code without a pointer to its config rule id", () => {
    expect(ruleIdOf("eslint(no-debugger)", "`debugger` statement is not allowed")).toBe(
      "no-debugger",
    );
    expect(ruleIdOf("typescript(no-explicit-any)", "Unexpected any.")).toBe(
      "typescript/no-explicit-any",
    );
    expect(ruleIdOf("starship-effect(no-effect-run)", "Effect.runSync in a domain")).toBe(
      "starship-effect/no-effect-run",
    );
    expect(ruleIdOf("plain-code", "no parentheses")).toBe("plain-code");
    expect(ruleIdOf(undefined, "Unexpected token")).toBe("starship/lint-run");
  });

  test("refuses text that is not JSON or not a report, and says why", () => {
    const notJson = decodeLintReport("note: bun lint has no rules");
    const wrongShape = decodeLintReport(JSON.stringify({ diagnostics: [{ code: "eslint(x)" }] }));
    expect(Result.isFailure(notJson)).toBe(true);
    expect(Result.isFailure(wrongShape)).toBe(true);
    expect(Result.merge(wrongShape)).toStartWith("the bun lint JSON report does not decode: ");
    expect(
      Result.getOrThrow(
        decodeLintReport('{ "diagnostics": [], "number_of_files": 4, "threads_count": 8 }'),
      ),
    ).toEqual({ diagnostics: [], number_of_files: 4 });
  });
});
