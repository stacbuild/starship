import { test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Schema } from "effect";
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
  for (const [name, content] of Object.entries(files)) {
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
  writeFiles(root, { ".oxlintrc.json": JSON.stringify(ROOT_CONFIG) });
  for (const [index, { config, files }] of projects.entries()) {
    const dir = join(root, String(index));
    writeFiles(dir, files);
    writeFiles(dir, {
      ".oxlintrc.json": JSON.stringify({ ...config(dir), options: undefined }),
    });
  }
  const { stdout, stderr } = Bun.spawnSync(
    [process.execPath, "lint", ...LINT_FLAGS, "--format=json", "--all", "."],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  const report = stdout.toString();
  if (!report.startsWith("{")) {
    throw new Error(`bun lint gave no report: ${report}${stderr.toString()}`);
  }
  const { diagnostics } = Schema.decodeUnknownSync(Report)(report);
  return projects.map((_, index) =>
    diagnostics
      .filter(({ filename }) => filename.startsWith(`${index}/`))
      .map((found) => ({ ...found, filename: found.filename.slice(`${index}/`.length) })),
  );
};

type LintTest = (
  name: string,
  project: LintProject,
  check: (diags: ReadonlyArray<DiagnosticSummary>) => void,
) => void;

export const lintTests = (): LintTest => {
  const projects: Array<LintProject> = [];
  let linted: ReadonlyArray<ReadonlyArray<DiagnosticSummary>> | undefined;
  const lintOnce = (): ReadonlyArray<ReadonlyArray<DiagnosticSummary>> => {
    const root = scratch();
    try {
      return lintAll(root, projects);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  return (name, project, check) => {
    const index = projects.push(project) - 1;
    test(name, () => {
      linted ??= lintOnce();
      check(linted[index] ?? []);
    });
  };
};

export function ruleHits(
  diags: ReadonlyArray<DiagnosticSummary>,
  code: string,
): Map<string, number> {
  const hits = new Map<string, number>();
  for (const diag of diags) {
    if (diag.code === code) {
      hits.set(diag.filename, (hits.get(diag.filename) ?? 0) + 1);
    }
  }
  return hits;
}

export const baseConfig =
  (options: StarshipOxlintOptions = {}) =>
  (): OxlintConfig =>
    createStarshipOxlintConfig(options);

export const starshipConfig =
  (config: StarshipConfigInput, options: Omit<ToOxlintOptions, "root"> = {}) =>
  (root: string): OxlintConfig =>
    toOxlintConfig(Starship.define(config), { root, ...options });

export const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "es2024",
    lib: ["es2024", "dom"],
    module: "preserve",
    strict: true,
  },
});

type Packages = StarshipConfigInput["workspaces"]["packages"];

export const CORE_ONLY = (packages: Packages): StarshipConfigInput => ({
  workspaces: { packages },
  packs: [{ pack: "core" }],
});

export const ROOT = (...workspaces: ReadonlyArray<string>): string =>
  JSON.stringify({ name: "root", private: true, workspaces });

export const pkg = (name: string, extra = {}): string => JSON.stringify({ name, ...extra });

export const sourceLines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `export const v${index} = ${index};\n\n`).join("");

export function hitsFrom(
  diags: ReadonlyArray<DiagnosticSummary>,
  code: string,
): Readonly<Record<string, number>> {
  return Object.fromEntries(ruleHits(diags, code));
}

export function messageOf(
  diags: ReadonlyArray<DiagnosticSummary>,
  code: string,
  file: string,
): string | undefined {
  return diags.find((diag) => diag.code === code && diag.filename === file)?.message;
}

export const lines = (...parts: ReadonlyArray<string>): string => `${parts.join("\n")}\n`;

export function removeProjects(): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}
