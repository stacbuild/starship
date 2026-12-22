import { ORACLE_FILES_GLOB } from "./files.ts";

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

export type BundleOrigins = {
  readonly [bundleKey: string]: string;
};

export type OracleVitestBundleResolve = {
  readonly fallback: string;
  readonly origins: BundleOrigins;
};

export function renderOracleVitestConfig(
  config: OracleVitestConfig,
  bundleResolve?: OracleVitestBundleResolve,
): string {
  if (bundleResolve === undefined || Object.keys(bundleResolve.origins).length === 0) {
    return `export default ${JSON.stringify(config, null, 2)};\n`;
  }
  const origins = JSON.stringify(bundleResolve.origins, null, 2);
  const fallback = JSON.stringify(bundleResolve.fallback);
  const testConfig = JSON.stringify(config.test, null, 2)
    .split("\n")
    .map((line, index) => (index === 0 ? line : `  ${line}`))
    .join("\n");
  return [
    String.raw`const BUNDLE = /[\\/]oracle-gaps-[^\\/]+[\\/]bundles[\\/](.+)-[0-9a-f]{16}\.mjs$/;`,
    String.raw`const NON_BARE = /^(?:\.{0,2}\/|#|[A-Za-z][A-Za-z0-9+.-]*:)/;`,
    `const ORIGINS = ${origins};`,
    `const FALLBACK = ${fallback};`,
    "export default {",
    "  plugins: [",
    "    {",
    '      name: "starship-oracle-bundle-resolve",',
    "      resolveId(source, importer) {",
    '        if (typeof importer !== "string" || NON_BARE.test(source)) {',
    "          return undefined;",
    "        }",
    "        const match = BUNDLE.exec(importer);",
    "        if (match === null) {",
    "          return undefined;",
    "        }",
    "        const origin = ORIGINS[match[1]] ?? FALLBACK;",
    "        return this.resolve(source, origin, { skipSelf: true });",
    "      },",
    "    },",
    "  ],",
    `  "test": ${testConfig},`,
    "};",
    "",
  ].join("\n");
}
