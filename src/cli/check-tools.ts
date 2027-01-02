import type { OracleIo } from "../oracle/runner.ts";
import { checkFormat } from "./format.ts";
import type { PackageScope } from "./package-scope.ts";
import { lintPackageArgs, scopeDirs } from "./package-scope.ts";
import type { StepTools } from "./step-findings.ts";
import type { RunOracle, ToolRun } from "./tool-reports.ts";
import { lintReportOf, oracleReportOf } from "./tool-reports.ts";
import { checkTypes } from "./typecheck.ts";

type CheckToolOptions = {
  readonly packages: PackageScope | undefined;
  readonly since: string | undefined;
  readonly runLint: (args: ReadonlyArray<string>, cwd: string, since?: string) => Promise<number>;
  readonly runOracle: RunOracle;
  readonly stderr: OracleIo["stderr"];
};

const NOTHING: ToolRun = { exitCode: 0, report: "" };

export function checkTools(options: CheckToolOptions): StepTools {
  const { packages, since, runLint, runOracle, stderr } = options;
  const inPackages = (
    root: string,
    run: (dirs: ReadonlyArray<string>) => Promise<ToolRun>,
  ): Promise<ToolRun> => {
    const dirs = packages === undefined ? [] : scopeDirs(root, packages);
    return packages !== undefined && dirs.length === 0 ? Promise.resolve(NOTHING) : run(dirs);
  };
  return {
    checkTypes: (root, config) => checkTypes(root, config, packages),
    checkFormat: (root) => checkFormat(root, packages),
    runLintReport: (root) =>
      inPackages(root, (dirs) =>
        lintReportOf((args, cwd) => runLint(args, cwd, since), root, lintPackageArgs(dirs)),
      ),
    runOwnershipReport: (root) =>
      inPackages(root, (dirs) =>
        oracleReportOf(runOracle, ["--ownership-only", ...dirs], root, stderr),
      ),
    runOracleReport: (root) =>
      inPackages(root, (dirs) => oracleReportOf(runOracle, dirs, root, stderr)),
  };
}
