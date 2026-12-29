import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Array, Function, Option, Record, Result, Schema, String } from "effect";
import type { StarshipConfigInput } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import type { StarshipOxlintOptions, ToOxlintOptions } from "./config.ts";
import { createStarshipOxlintConfig, toOxlintConfig } from "./config.ts";
import type { OxlintConfig } from "./oxlint-types.ts";
import { LINT_FLAGS } from "./runner.ts";

const dirs: Array<string> = [];

const Diagnostic = Schema.Struct({
  code: Schema.String,
  filename: Schema.String,
  message: Schema.String,
});

const Report = Schema.fromJsonString(Schema.Struct({ diagnostics: Schema.Array(Diagnostic) }));

export type DiagnosticSummary = typeof Diagnostic.Type;

type Files = Readonly<Record<string, string>>;

export type LintProject = {
  readonly config: (root: string) => OxlintConfig;
  readonly files: Files;
};

const writeFiles = (dir: string, files: Files): void => {
  for (const [name, content] of Record.toEntries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
};

const scratch = (): string => realpathSync(mkdtempSync(join(tmpdir(), "starship-lint-plugin-")));

export function scratchProject(files: Files): string {
  const dir = scratch();
  dirs.push(dir);
  writeFiles(dir, files);
  return dir;
}

const ROOT_CONFIG: OxlintConfig = {
  options: { reportUnusedDisableDirectives: "error", typeAware: true },
};

const lintAll = (
  root: string,
  projects: ReadonlyArray<LintProject>,
): ReadonlyArray<ReadonlyArray<DiagnosticSummary>> => {
  writeFiles(root, {
    ".oxlintrc.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(ROOT_CONFIG),
    ),
  });
  for (const [index, { config, files }] of projects.entries()) {
    const dir = join(root, globalThis.String(index));
    writeFiles(dir, files);
    writeFiles(dir, {
      ".oxlintrc.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          ...config(dir),
          options: undefined,
        }),
      ),
    });
  }
  const { stdout, stderr } = Bun.spawnSync(
    [process.execPath, "lint", ...LINT_FLAGS, "--format=json", "--all", "."],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  const report = stdout.toString();
  if (!String.startsWith("{")(report)) {
    throw new Error(`bun lint gave no report: ${report}${stderr.toString()}`);
  }
  const { diagnostics } = Result.getOrThrow(Schema.decodeResult(Report)(report));
  return Array.map(projects, (_, index) =>
    Array.map(
      Array.filter(diagnostics, ({ filename }) => String.startsWith(`${index}/`)(filename)),
      (found) => ({ ...found, filename: String.slice(`${index}/`.length)(found.filename) }),
    ),
  );
};

type Linted = (
  project: LintProject,
  check: (diags: ReadonlyArray<DiagnosticSummary>) => void,
) => () => void;

export const lintTogether = (): Linted => {
  const projects: Array<LintProject> = [];
  let results: ReadonlyArray<ReadonlyArray<DiagnosticSummary>> | undefined;
  const lintOnce = (): ReadonlyArray<ReadonlyArray<DiagnosticSummary>> => {
    const root = scratch();
    try {
      return lintAll(root, projects);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  return (project, check) => {
    const index = projects.push(project) - 1;
    return () => {
      results ??= lintOnce();
      check(results[index] ?? []);
    };
  };
};

export const ruleHits: {
  (code: string): (diags: ReadonlyArray<DiagnosticSummary>) => Map<string, number>;
  (diags: ReadonlyArray<DiagnosticSummary>, code: string): Map<string, number>;
} = Function.dual(
  2,
  (diags: ReadonlyArray<DiagnosticSummary>, code: string): Map<string, number> => {
    const hits = new Map<string, number>();
    for (const diag of diags) {
      if (diag.code === code) {
        hits.set(diag.filename, (hits.get(diag.filename) ?? 0) + 1);
      }
    }
    return hits;
  },
);

export const baseConfig =
  (options: StarshipOxlintOptions = {}) =>
  (): OxlintConfig =>
    createStarshipOxlintConfig(options);

export const starshipConfig: {
  (
    options?: Omit<ToOxlintOptions, "root">,
  ): (config: StarshipConfigInput) => (root: string) => OxlintConfig;
  (
    config: StarshipConfigInput,
    options?: Omit<ToOxlintOptions, "root">,
  ): (root: string) => OxlintConfig;
} = Function.dual(
  (args) =>
    args.length >= 2 ||
    (args.length === 1 &&
      typeof args[0] === "object" &&
      args[0] !== null &&
      "workspaces" in args[0]),
  (config: StarshipConfigInput, options: Omit<ToOxlintOptions, "root"> = {}) =>
    (root: string): OxlintConfig =>
      toOxlintConfig(Starship.define(config), { root, ...options }),
);

export const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: {
      target: "es2024",
      lib: ["es2024", "dom"],
      module: "preserve",
      strict: true,
    },
  }),
);

type Packages = StarshipConfigInput["workspaces"]["packages"];

export const CORE_ONLY = (packages: Packages): StarshipConfigInput => ({
  workspaces: { packages },
  packs: [{ pack: "core" }],
});

export const ROOT = (...workspaces: ReadonlyArray<string>): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "root",
      private: true,
      workspaces,
    }),
  );

export const pkg: {
  (extra?: Readonly<Record<string, unknown>>): (name: string) => string;
  (name: string, extra?: Readonly<Record<string, unknown>>): string;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (name: string, extra: Readonly<Record<string, unknown>> = {}): string =>
    Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name, ...extra }),
    ),
);

export const sourceLines = (count: number): string =>
  Array.join(
    globalThis.Array.from(
      { length: count },
      (_, index) => `export const v${index} = ${index};\n\n`,
    ),
    "",
  );

export const hitsFrom: {
  (code: string): (diags: ReadonlyArray<DiagnosticSummary>) => Readonly<Record<string, number>>;
  (diags: ReadonlyArray<DiagnosticSummary>, code: string): Readonly<Record<string, number>>;
} = Function.dual(
  2,
  (diags: ReadonlyArray<DiagnosticSummary>, code: string): Readonly<Record<string, number>> =>
    Record.fromEntries(ruleHits(diags, code)),
);

export const messageOf: {
  (code: string, file: string): (diags: ReadonlyArray<DiagnosticSummary>) => string | undefined;
  (diags: ReadonlyArray<DiagnosticSummary>, code: string, file: string): string | undefined;
} = Function.dual(
  3,
  (diags: ReadonlyArray<DiagnosticSummary>, code: string, file: string): string | undefined =>
    Option.getOrUndefined(
      Array.findFirst(diags, (diag) => diag.code === code && diag.filename === file),
    )?.message,
);

export const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

export function removeProjects(): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}
