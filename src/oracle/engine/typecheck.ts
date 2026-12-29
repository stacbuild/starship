import { Array, Function } from "effect";
import { realPathOf } from "@tanstack/oracles/oracle-gaps/paths.mjs";
import { typecheckOracleFiles } from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
import type {
  CheckedFile,
  Diagnostic,
  TypecheckReport,
} from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
import { typescript } from "./syntax-nodes.ts";
import type { TypeProblem, TypeProject } from "./type-errors.ts";

const diagnosticsOf = (errors: ReadonlyArray<TypeProblem>): ReadonlyArray<Diagnostic> =>
  Array.map(errors, ({ code, message }, start) => ({
    category: typescript.DiagnosticCategory.Error,
    code,
    start,
    messageText: message,
  }));

type Report = {
  readonly report: TypecheckReport;
  readonly projects: ReadonlyArray<TypeProject>;
};

type Typecheck = {
  readonly projects: ReadonlyArray<TypeProject>;
  readonly reportWith: (errors: ReadonlyArray<TypeProblem>) => TypecheckReport;
};

const reportOn = (
  pkg: string,
  oracleFiles: ReadonlyArray<string>,
  config: string | undefined,
  errors: ReadonlyArray<TypeProblem>,
): Report => {
  const errorsIn = new Map<CheckedFile, ReadonlyArray<TypeProblem>>();
  const projects = new Map<string, Array<string>>();
  const report = typecheckOracleFiles(
    {
      ...typescript,
      createCompilerHost: () => undefined,
      createProgram: ({ options: { configFilePath = "" } }) => {
        const files: Array<string> = [];
        projects.set(configFilePath, files);
        return {
          getSourceFile: (name) => {
            const real = realPathOf(name);
            const own = Array.filter(errors, (error) => realPathOf(error.file) === real);
            const file: CheckedFile = {
              getLineAndCharacterOfPosition: (index) => ({
                line: (own[index]?.line ?? 1) - 1,
                character: (own[index]?.column ?? 1) - 1,
              }),
            };
            files.push(real);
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
  return {
    report,
    projects: globalThis.Array.from(projects, ([path, files]) => ({
      config: realPathOf(path),
      files,
    })),
  };
};

export const planTypecheck: {
  (oracleFiles: ReadonlyArray<string>, config: string | undefined): (pkg: string) => Typecheck;
  (pkg: string, oracleFiles: ReadonlyArray<string>, config: string | undefined): Typecheck;
} = Function.dual(
  3,
  (pkg: string, oracleFiles: ReadonlyArray<string>, config: string | undefined): Typecheck => {
    const { projects, report } = reportOn(pkg, oracleFiles, config, []);
    return {
      projects,
      reportWith: (errors) =>
        errors.length === 0 ? report : reportOn(pkg, oracleFiles, config, errors).report,
    };
  },
);
