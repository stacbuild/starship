const anyCase = (word: string): string =>
  word
    .split("")
    .map((char) => `[${char.toLowerCase()}${char.toUpperCase()}]`)
    .join("");

export const SOURCE_EXTENSIONS: ReadonlyArray<string> = [
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
];

const EXTENSION_GLOB = `{${SOURCE_EXTENSIONS.map(anyCase).join(",")}}`;

export const ORACLE_FILES_GLOB = `**/*.${anyCase("oracle")}*.${anyCase("test")}.${EXTENSION_GLOB}`;

export const SMOKE_FILES_GLOB = `**/*.${anyCase("smoke")}.${anyCase("test")}.${EXTENSION_GLOB}`;

const EXTENSION = "(?:[cm]?[jt]s|[jt]sx)";

const ORACLE_FILE_PATTERN = new RegExp(`\\.oracle[^/\\\\]*\\.test\\.${EXTENSION}$`, "i");

const SMOKE_FILE_PATTERN = new RegExp(`\\.smoke\\.test\\.${EXTENSION}$`, "i");

const TEST_FILE_PATTERN = new RegExp(`[._](?:test|spec)\\.${EXTENSION}$`, "i");

const SOURCE_FILE_PATTERN = new RegExp(`\\.${EXTENSION}$`, "i");

const DECLARATION_FILE_PATTERN = new RegExp(`\\.d\\.${EXTENSION}$`, "i");

export function isSmokeFile(path: string): boolean {
  return SMOKE_FILE_PATTERN.test(path);
}

export function isOracleFile(path: string): boolean {
  return ORACLE_FILE_PATTERN.test(path) && !isSmokeFile(path);
}

export function isTestFile(path: string): boolean {
  return TEST_FILE_PATTERN.test(path);
}

export function isSourceFile(path: string): boolean {
  return SOURCE_FILE_PATTERN.test(path) && !DECLARATION_FILE_PATTERN.test(path);
}

export function isProductionFile(path: string): boolean {
  return isSourceFile(path) && !isTestFile(path) && !isOracleFile(path);
}
