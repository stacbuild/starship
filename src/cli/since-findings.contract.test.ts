import { Array, Record, String } from "effect";
import { describe, expect, test } from "bun:test";
import type { SinceFinding } from "./since-findings.ts";
import { labelFindings } from "./since-findings.ts";

type Files = Readonly<Record<string, string>>;

const tree = (root: string, files: Files, findings: ReadonlyArray<SinceFinding>) => ({
  roots: [root],
  findings,
  textOf: (file: string) => files[file],
});

const lintAt = (file: string, line: number, message = "Unexpected console"): SinceFinding => ({
  step: "lint",
  rule: "no-console",
  group: ".",
  file,
  line,
  message,
});

const linesWith = (files: Files, needle: string): ReadonlyArray<SinceFinding> =>
  Array.flatMap(Record.toEntries(files), ([file, text]) =>
    Array.flatMap(String.split(text, "\n"), (line, at) =>
      String.includes(needle)(line) ? [lintAt(file, at + 1)] : [],
    ),
  );

const places = (found: ReadonlyArray<SinceFinding>): ReadonlyArray<string> =>
  Array.map(found, ({ file, line }) => `${file}:${line}`);

const messageAt = (message: string): SinceFinding => lintAt("a.ts", 1, message);

const label = (before: Files, after: Files) => {
  const { fresh, inherited } = labelFindings(
    tree("/repo", after, linesWith(after, "console")),
    tree("/base", before, linesWith(before, "console")),
  );
  return { fresh: places(fresh), inherited: places(inherited) };
};

describe("labelFindings", () => {
  test("a finding on a line that moved or was indented again is inherited", () => {
    expect(
      label(
        { "a.ts": "console.log(1);\n" },
        { "a.ts": "const b = 1;\nif (b) {\n  console.log(1);\n}\n" },
      ),
    ).toEqual({ fresh: [], inherited: ["a.ts:3"] });
  });

  test("a finding in another file or on another line is new", () => {
    expect(
      label(
        { "a.ts": "console.log(1);\n" },
        { "a.ts": "console.log(2);\nconsole.log(1);\n", "b.ts": "console.log(1);\n" },
      ),
    ).toEqual({ fresh: ["a.ts:1", "b.ts:1"], inherited: ["a.ts:2"] });
  });

  test("a finding that replaces a fixed one is new, and a second copy of a line is new", () => {
    expect(label({ "a.ts": "console.log(1);\n" }, { "a.ts": "console.log(2);\n" })).toEqual({
      fresh: ["a.ts:1"],
      inherited: [],
    });
    expect(
      label({ "a.ts": "console.log(1);\n" }, { "a.ts": "console.log(1);\nconsole.log(1);\n" }),
    ).toEqual({ fresh: ["a.ts:2"], inherited: ["a.ts:1"] });
  });

  test("numbers and the checkout's own path in a message do not make a finding new", () => {
    const text = "one\ntwo\nthree\n";
    const labeled = labelFindings(
      tree("/repo", { "a.ts": `zero\n${text}` }, [
        lintAt("a.ts", 3, "/repo/a.ts has 612 lines of code, over its 500-line budget."),
      ]),
      tree("/base", { "a.ts": text }, [
        lintAt("a.ts", 3, "/base/a.ts has 611 lines of code, over its 500-line budget."),
      ]),
    );
    expect(labeled).toMatchObject({ fresh: [], inherited: [{ line: 3 }] });
  });

  test("an error code or a dated id in a message is no loose number", () => {
    const labeled = labelFindings(
      tree("/repo", { "a.ts": "x\n" }, [
        messageAt("error TS2322: no"),
        messageAt("2026-01-02-slow: due"),
      ]),
      tree("/base", { "a.ts": "x\n" }, [
        messageAt("error TS2345: no"),
        messageAt("2026-01-01-slow: due"),
      ]),
    );
    expect(labeled.fresh).toHaveLength(2);
  });
});
