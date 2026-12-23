import { join } from "node:path";
import { realPathOf } from "@tanstack/oracles/oracle-gaps/paths.mjs";
import { typecheckOracleFiles } from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
import type {
  CheckedFile,
  Diagnostic,
  TypecheckReport,
} from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
import { typescript } from "./syntax-nodes.ts";

type TypeError = {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: number;
  readonly message: string;
};

type ErrorsByConfig = ReadonlyMap<string, ReadonlyArray<TypeError>>;

type Typecheck = {
  readonly report: (oracleFiles: ReadonlyArray<string>) => Promise<TypecheckReport>;
};

const ERROR_LINE =
  /^(?<file>.+?)\((?<line>\d+),(?<column>\d+)\): error TS(?<code>\d+): (?<text>.*)$/;
const DETAIL_LINE = /^\s+\S/;

const readErrors = (pkg: string, output: string): ReadonlyArray<TypeError> => {
  const errors: Array<TypeError> = [];
  for (const line of output.split("\n")) {
    const found = ERROR_LINE.exec(line)?.groups;
    const last = errors.at(-1);
    if (found !== undefined) {
      errors.push({
        file: join(pkg, found["file"] ?? ""),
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

const checkConfig = async (pkg: string, config: string): Promise<ReadonlyArray<TypeError>> => {
  const child = Bun.spawn(
    [
      process.env["BUN"] ?? "bun",
      "check",
      "-p",
      config,
      "--no-pretty",
      "--all",
      "--no-script",
      "--skipLibCheck",
    ],
    {
      cwd: pkg,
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
  const errors = readErrors(pkg, output);
  if (exitCode !== 0 && errors.length === 0) {
    throw new Error(`bun check failed: ${problem === "" ? output : problem}`);
  }
  return errors;
};

const diagnosticsOf = (errors: ReadonlyArray<TypeError>): ReadonlyArray<Diagnostic> =>
  errors.map(({ code, message }, start) => ({
    category: typescript.DiagnosticCategory.Error,
    code,
    start,
    messageText: message,
  }));

const reportWith = (
  pkg: string,
  oracleFiles: ReadonlyArray<string>,
  config: string | undefined,
  errorsOf: (config: string) => ReadonlyArray<TypeError>,
): TypecheckReport => {
  const errorsIn = new Map<CheckedFile, ReadonlyArray<TypeError>>();
  return typecheckOracleFiles(
    {
      ...typescript,
      createCompilerHost: () => undefined,
      createProgram: ({ options }) => {
        const errors = errorsOf(options.configFilePath ?? "");
        return {
          getSourceFile: (name) => {
            const real = realPathOf(name);
            const own = errors.filter((error) => realPathOf(error.file) === real);
            const file: CheckedFile = {
              getLineAndCharacterOfPosition: (index) => ({
                line: (own[index]?.line ?? 1) - 1,
                character: (own[index]?.column ?? 1) - 1,
              }),
            };
            errorsIn.set(file, own);
            return file;
          },
          getSyntacticDiagnostics: () => [],
          getSemanticDiagnostics: (file) => diagnosticsOf(errorsIn.get(file) ?? []),
        };
      },
    },
    pkg,
    oracleFiles,
    { config },
  );
};

export const startTypecheck = (pkg: string, config: string | undefined): Typecheck => {
  const checks = new Map<string, Promise<ReadonlyArray<TypeError>>>();
  const check = (path: string): Promise<ReadonlyArray<TypeError>> => {
    const running = checks.get(path) ?? checkConfig(pkg, path);
    running.catch(() => undefined);
    checks.set(path, running);
    return running;
  };
  void check(join(pkg, config ?? "tsconfig.json"));
  return {
    report: async (oracleFiles) => {
      const asked = new Set<string>();
      const clean = reportWith(pkg, oracleFiles, config, (path) => {
        asked.add(path);
        return [];
      });
      const found: ErrorsByConfig = new Map(
        await Promise.all(Array.from(asked, async (path) => [path, await check(path)] as const)),
      );
      return [...found.values()].every((errors) => errors.length === 0)
        ? clean
        : reportWith(pkg, oracleFiles, config, (path) => found.get(path) ?? []);
    },
  };
};
