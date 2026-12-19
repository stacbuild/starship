import { ORACLE_FILES_GLOB, SMOKE_FILES_GLOB } from "./files.ts";

export type OracleVitestOptions = {
  readonly include?: ReadonlyArray<string>;
  readonly exclude?: ReadonlyArray<string>;
  readonly setupFiles?: ReadonlyArray<string>;
};

export type OracleVitestTestConfig = {
  readonly include: ReadonlyArray<string>;
  readonly exclude: ReadonlyArray<string>;
  readonly setupFiles: ReadonlyArray<string>;
  readonly environment: "node";
  readonly passWithNoTests: false;
};

export type OracleVitestConfig = {
  readonly test: OracleVitestTestConfig;
};

export const SKIPPED_DIRS: ReadonlyArray<string> = ["node_modules", "dist", "build", "coverage"];

export const ORACLE_VITEST_EXCLUDE: ReadonlyArray<string> = [
  ...SKIPPED_DIRS.map((dir) => `**/${dir}/**`),
  "**/.*/**",
  SMOKE_FILES_GLOB,
];

const GLOB_SYNTAX = /[\\*?[\]{}()!+@]/g;

export function exactIncludes(files: ReadonlyArray<string>): ReadonlyArray<string> {
  return files.map((file) => file.replaceAll(GLOB_SYNTAX, String.raw`\$&`));
}

export function createOracleVitestConfig(options: OracleVitestOptions = {}): OracleVitestConfig {
  return {
    test: {
      include: [...(options.include ?? [ORACLE_FILES_GLOB])],
      exclude: [...(options.exclude ?? ORACLE_VITEST_EXCLUDE)],
      setupFiles: [...(options.setupFiles ?? [])],
      environment: "node",
      passWithNoTests: false,
    },
  };
}

export function renderOracleVitestConfig(config: OracleVitestConfig): string {
  return `export default ${JSON.stringify(config, null, 2)};\n`;
}
