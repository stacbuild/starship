import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StarshipConfigInput } from "../core/index.ts";
import { LINT_FLAGS } from "./runner.ts";

const CONFIG_MODULE = join(import.meta.dir, "config.ts");
const CORE_MODULE = join(import.meta.dir, "../core/index.ts");
const dirs: Array<string> = [];

export type DiagnosticSummary = {
  readonly code: string;
  readonly filename: string;
  readonly message: string;
};

export function scratchProject(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-lint-plugin-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function isUnknownArray(value: unknown): value is ReadonlyArray<unknown> {
  return Array.isArray(value);
}

export function lintJson(dir: string, target = "."): Array<DiagnosticSummary> {
  const proc = Bun.spawnSync(
    [process.execPath, "lint", ...LINT_FLAGS, "--format=json", "--all", target],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const parsed: unknown = JSON.parse(proc.stdout.toString());
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return [];
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "diagnostics" && isUnknownArray(value)) {
      const results: Array<DiagnosticSummary> = [];
      for (const item of value) {
        if (typeof item === "object" && item !== null && !Array.isArray(item)) {
          let code = "";
          let filename = "";
          let message = "";
          for (const [field, val] of Object.entries(item)) {
            if (field === "code" && typeof val === "string") {
              code = val;
            } else if (field === "filename" && typeof val === "string") {
              filename = val;
            } else if (field === "message" && typeof val === "string") {
              message = val;
            }
          }
          results.push({ code, filename, message });
        }
      }
      return results;
    }
  }
  return [];
}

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

type JsonValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue };

type BaseSourceOptions = {
  readonly noProseComments?: boolean;
  readonly overrides?: JsonValue;
};

export function baseConfigSource(options: BaseSourceOptions = {}): string {
  return [
    `import { createStarshipOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
    `export default createStarshipOxlintConfig(${JSON.stringify({
      noProseComments: options.noProseComments === true,
      overrides: options.overrides,
    })});`,
    "",
  ].join("\n");
}

export function starshipConfigSource(
  config: StarshipConfigInput,
  options: { readonly [key: string]: JsonValue } = {},
): string {
  return [
    `import { Starship } from ${JSON.stringify(CORE_MODULE)};`,
    `import { toOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
    `const config = Starship.define(${JSON.stringify(config)});`,
    `export default toOxlintConfig(config, { root: import.meta.dir, ...${JSON.stringify(options)} });`,
    "",
  ].join("\n");
}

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
