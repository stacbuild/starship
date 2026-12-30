import { existsSync, readFileSync, realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { Array, Function, Option, Order, Predicate, Result, Schema, String } from "effect";
import type { RuleMeta, StarshipConfig } from "../core/index.ts";
import { loadStarshipConfig } from "../dag/index.ts";
import { bunVersionProblem } from "../lint/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { typecheckProjects } from "../tsconfig/index.ts";
import type { PackageScope } from "./package-scope.ts";
import { inDirs, scopeDirs } from "./package-scope.ts";
import { declaresEffect } from "./packs.ts";

export const TYPECHECK_RULE_META = {
  "starship/type-error": {
    id: "starship/type-error",
    why: "A type error or an Effect diagnostic is a mistake the compiler already found, and lint, oracles, and tests run without checking types.",
    ways: [
      {
        safety: "care",
        text: "Fix the code or its type at the line the error names. Narrow with a check or decode with an Effect Schema instead of adding `as`, `!`, or `@ts-expect-error`.",
      },
    ],
    example: {
      finding:
        "packages/model/src/order.ts(4,14): error TS2322: Type 'string' is not assignable to type 'number'.",
      fixed: "export const total: number = Number.parseInt(raw, 10);",
    },
  },
  "starship/typecheck-run": {
    id: "starship/typecheck-run",
    why: "A type checker that cannot start checks nothing, so its failure must not read as a clean typecheck.",
    ways: [
      {
        safety: "safe",
        text: "With `Starship.effect()`, install the checker at the workspace root: `bun add --dev --exact @effect/tsgo`.",
      },
      {
        safety: "care",
        text: "Run `starship typecheck` and fix the problem it prints.",
      },
    ],
    example: {
      finding: "Starship.effect() is in packs, and @effect/tsgo is not installed",
      fixed: "@effect/tsgo in the root devDependencies",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type TypeDiagnostic = {
  readonly file: string | undefined;
  readonly line: number | undefined;
  readonly message: string;
};

export type ProjectTypes = {
  readonly project: string;
  readonly exitCode: number;
  readonly output: string;
  readonly diagnostics: ReadonlyArray<TypeDiagnostic>;
};

export type TypecheckRun =
  | {
      readonly status: "checked";
      readonly checker: string;
      readonly projects: ReadonlyArray<ProjectTypes>;
    }
  | { readonly status: "refused"; readonly problem: string };

type Checker = { readonly name: string; readonly args: ReadonlyArray<string> };

const MAX_CHECKERS = 4;

const TSGO = "@effect/tsgo";

const TSGO_BIN = "effect-tsgo";

const TYPECHECK_USAGE = Array.join(
  [
    "Usage: starship typecheck",
    "",
    "Type check every tsconfig.json of the declared workspaces, and the tsconfigs they reference:",
    "with `effect-tsgo tsrs`, which adds the Effect diagnostics, when Starship.effect() is in packs,",
    "and with `bun check` otherwise.",
    "",
    "Options:",
    "  -h, --help  Print this usage",
  ],
  "\n",
);

const DIAGNOSTIC =
  /^(?:(?<file>[^\s].*?)\((?<line>\d+),\d+\): )?(?:error|warning|suggestion|message) TS\d+: .*$/;

const DETAIL = /^\s+\S/;

const TsgoManifest = Schema.Struct({ bin: Schema.Record(Schema.String, Schema.String) });

const decodeTsgoManifest = Schema.decodeUnknownOption(Schema.fromJsonString(TsgoManifest));

function typeDiagnostics(output: string): ReadonlyArray<TypeDiagnostic> {
  const diagnostics: Array<TypeDiagnostic> = [];
  let open = false;
  for (const text of Array.map(String.split(output, "\n"), (line) => String.trimEnd(line))) {
    const found = DIAGNOSTIC.exec(text);
    const last = diagnostics.at(-1);
    if (found !== null) {
      const line = found.groups?.line;
      const rawFile = found.groups?.file;
      diagnostics.push({
        file: rawFile === undefined ? undefined : String.replaceAll("\\", "/")(rawFile),
        line: line === undefined ? undefined : Number(line),
        message: text,
      });
      open = true;
    } else if (open && last !== undefined && DETAIL.test(text)) {
      diagnostics.splice(-1, 1, { ...last, message: `${last.message}\n${text}` });
    } else {
      open = false;
    }
  }
  return diagnostics;
}

export function distinctDiagnostics(
  projects: ReadonlyArray<ProjectTypes>,
): ReadonlyArray<TypeDiagnostic> {
  const seen = new Map<string, TypeDiagnostic>();
  for (const { project, diagnostics } of projects) {
    for (const { file = project, line, message } of diagnostics) {
      if (!seen.has(message)) {
        seen.set(message, { file, line, message });
      }
    }
  }
  return [...seen.values()];
}

function tsgoManifest(root: string, projects: ReadonlyArray<string>): string | undefined {
  for (const dir of [root, ...Array.map(projects, (project) => join(root, dirname(project)))]) {
    try {
      return Bun.resolveSync(`${TSGO}/package.json`, dir);
    } catch {
      continue;
    }
  }
  return undefined;
}

function tsgoBin(root: string, projects: ReadonlyArray<string>): string | undefined {
  const manifest = tsgoManifest(root, projects);
  if (manifest === undefined) {
    return undefined;
  }
  const bin = Option.getOrUndefined(decodeTsgoManifest(readFileSync(manifest, "utf8")))?.bin[
    TSGO_BIN
  ];
  const path = bin === undefined ? undefined : join(dirname(manifest), bin);
  return path !== undefined && existsSync(path) ? path : undefined;
}

function checkerOf(
  root: string,
  config: StarshipConfig,
  projects: ReadonlyArray<string>,
): Result.Result<Checker, string> {
  if (!declaresEffect(config)) {
    return Result.succeed({
      name: "bun check",
      args: ["check", "--no-script", "--no-pretty", "--all"],
    });
  }
  const bin = tsgoBin(root, projects);
  return bin === undefined
    ? Result.fail(
        `Starship.effect() is in packs, and ${TSGO} is not installed; run \`bun add --dev --exact ${TSGO}\` at the workspace root`,
      )
    : Result.succeed({
        name: `${TSGO_BIN} tsrs`,
        args: [bin, "tsrs", "--noEmit", "--pretty", "false"],
      });
}

async function checkProject(cwd: string, checker: Checker, project: string): Promise<ProjectTypes> {
  const child = Bun.spawn([process.execPath, ...checker.args, "-p", project], {
    cwd,
    env: { ...process.env, BUN_BE_BUN: "1", PWD: cwd },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = String.trim(`${stdout}${stderr}`);
  return { project, exitCode, output, diagnostics: typeDiagnostics(output) };
}

export const checkTypes: {
  (config: StarshipConfig, packages?: PackageScope): (root: string) => Promise<TypecheckRun>;
  (root: string, config: StarshipConfig, packages?: PackageScope): Promise<TypecheckRun>;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  async (root: string, config: StarshipConfig, packages?: PackageScope): Promise<TypecheckRun> => {
    const unsupported = bunVersionProblem(Bun.version);
    if (unsupported !== undefined) {
      return { status: "refused", problem: unsupported };
    }
    const dirs = packages === undefined ? undefined : scopeDirs(root, packages);
    const projects = Array.filter(
      typecheckProjects(root, config),
      (project) => dirs === undefined || inDirs(dirs, project),
    );
    if (projects.length === 0) {
      return { status: "checked", checker: "no checker", projects: [] };
    }
    const checker = checkerOf(root, config, projects);
    if (Result.isFailure(checker)) {
      return { status: "refused", problem: checker.failure };
    }
    const cwd = realpathSync(root);
    const pending = [...projects];
    const checked: Array<ProjectTypes> = [];
    const work = async (): Promise<void> => {
      for (let project = pending.shift(); project !== undefined; project = pending.shift()) {
        checked.push(await checkProject(cwd, checker.success, project));
      }
    };
    const width = Math.min(MAX_CHECKERS, Math.ceil(availableParallelism() / 2));
    await Promise.all(globalThis.Array.from({ length: width }, work));
    return {
      status: "checked",
      checker: checker.success.name,
      projects: Array.sort(
        checked,
        Order.make<ProjectTypes>((a, b) => {
          const diff = projects.indexOf(a.project) - projects.indexOf(b.project);
          return diff < 0 ? -1 : diff > 0 ? 1 : 0;
        }),
      ),
    };
  },
);

export function typecheckExitCode(run: TypecheckRun): number {
  if (run.status === "refused") {
    return 2;
  }
  const failed = Array.filter(run.projects, (project) => project.exitCode !== 0);
  return failed.length === 0
    ? 0
    : Array.some(failed, ({ diagnostics }) => diagnostics.length === 0)
      ? 2
      : 1;
}

function reportTypes(run: TypecheckRun, io: OracleIo): void {
  if (run.status === "refused") {
    io.stderr(`✗ typecheck: ${run.problem}\n`);
    return;
  }
  const { projects, checker } = run;
  if (projects.length === 0) {
    io.stdout("✓ typecheck: no checked workspace holds a tsconfig.json\n");
    return;
  }
  const failed = Array.filter(projects, (project) => project.exitCode !== 0);
  for (const { project, output, exitCode, diagnostics } of projects) {
    if (exitCode !== 0 && diagnostics.length === 0) {
      io.stdout(`${project}: ${checker} exited ${exitCode} without a diagnostic\n${output}\n`);
    }
  }
  for (const { message } of distinctDiagnostics(projects)) {
    io.stdout(`${message}\n`);
  }
  io.stdout(
    failed.length === 0
      ? `✓ typecheck: ${projects.length} project(s) pass ${checker}\n`
      : `✗ typecheck: ${failed.length} of ${projects.length} project(s) fail ${checker}: ${Array.join(
          Array.map(failed, ({ project }) => project),
          ", ",
        )}\n`,
  );
}

export const runTypecheck: {
  (
    root: string,
    io: OracleIo,
    packages?: PackageScope,
  ): (args: ReadonlyArray<string>) => Promise<number>;
  (
    args: ReadonlyArray<string>,
    root: string,
    io: OracleIo,
    packages?: PackageScope,
  ): Promise<number>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (
    args: ReadonlyArray<string>,
    root: string,
    io: OracleIo,
    packages?: PackageScope,
  ): Promise<number> => {
    const [first] = args;
    if (first === "--help" || first === "-h") {
      io.stdout(`${TYPECHECK_USAGE}\n`);
      return 0;
    }
    if (first !== undefined) {
      io.stderr(`Unknown argument: ${first}\n\n${TYPECHECK_USAGE}\n`);
      return 1;
    }
    const loaded = loadStarshipConfig(root);
    if (Result.isFailure(loaded)) {
      io.stderr(`starship typecheck: ${loaded.failure}\n`);
      return 2;
    }
    const run = await checkTypes(root, loaded.success, packages);
    reportTypes(run, io);
    return typecheckExitCode(run);
  },
);
