import { Array, Result, Schema, String } from "effect";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { messageOf } from "./error-text.ts";

export type TypeProblem = {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: number;
  readonly message: string;
};

export type TypeProject = {
  readonly config: string;
  readonly files: ReadonlyArray<string>;
};

export type TypeErrors =
  | { readonly kind: "found"; readonly errors: ReadonlyArray<TypeProblem> }
  | { readonly kind: "failed"; readonly error: string };

const ERROR_LINE =
  /^(?<file>.+?)\((?<line>\d+),(?<column>\d+)\): error TS(?<code>\d+): (?<text>.*)$/;
const DETAIL_LINE = /^\s+\S/;

const readErrors = (directory: string, output: string): ReadonlyArray<TypeProblem> => {
  const errors: Array<TypeProblem> = [];
  for (const line of String.split(output, "\n")) {
    const found = ERROR_LINE.exec(line)?.groups;
    const last = errors.at(-1);
    if (found !== undefined) {
      errors.push({
        file: resolve(directory, found["file"] ?? ""),
        line: Number(found["line"]),
        column: Number(found["column"]),
        code: Number(found["code"]),
        message: found["text"] ?? "",
      });
    } else if (last !== undefined && DETAIL_LINE.test(line)) {
      errors.splice(-1, 1, { ...last, message: `${last.message} ${line}` });
    }
  }
  return errors;
};

const checkTogether = async (
  projects: ReadonlyArray<TypeProject>,
): Promise<ReadonlyArray<TypeProblem>> => {
  const files = Array.flatMap(projects, (project) => project.files);
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "starship-oracle-types-")));
  const config = join(directory, "tsconfig.json");
  const references = Array.map(projects, (project) => ({ path: project.config }));
  writeFileSync(
    config,
    Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ files: [], references }),
    ),
  );
  try {
    const child = Bun.spawn(
      [
        process.env["BUN"] ?? process.execPath,
        "check",
        "-p",
        config,
        "--no-pretty",
        "--all",
        "--no-script",
        "--skipLibCheck",
        ...(files.length === 0 ? [] : ["--no-follow-imports", ...files]),
      ],
      {
        cwd: directory,
        env: { ...process.env, BUN_BE_BUN: "1" },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [output, problem, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const errors = readErrors(directory, output);
    if (exitCode !== 0 && errors.length === 0) {
      throw new Error(`bun check failed: ${problem === "" ? output : problem}`);
    }
    return errors;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const checkAlone = async (projects: ReadonlyArray<TypeProject>): Promise<TypeErrors> => {
  try {
    const errors = await Promise.all(Array.map(projects, (project) => checkTogether([project])));
    return { kind: "found", errors: errors.flat() };
  } catch (error) {
    return { kind: "failed", error: messageOf(error) };
  }
};

export const findTypeErrors = async (
  packages: ReadonlyArray<ReadonlyArray<TypeProject>>,
): Promise<ReadonlyArray<TypeErrors>> => {
  const projects = packages.flat();
  try {
    const errors = projects.length === 0 ? [] : await checkTogether(projects);
    return Array.map(packages, () => ({ kind: "found", errors }));
  } catch {
    return Promise.all(Array.map(packages, checkAlone));
  }
};
