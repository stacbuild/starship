const anyCase = (word: string): string =>
  word
    .split("")
    .map((char) => `[${char.toLowerCase()}${char.toUpperCase()}]`)
    .join("");

const TEST_EXTENSIONS = ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"];

export const TEST_FILES_GLOB = `**/*{.,_}{${anyCase("test")},${anyCase("spec")}}.{${TEST_EXTENSIONS.map(anyCase).join(",")}}`;

export const TEST_FILES: ReadonlyArray<string> = [TEST_FILES_GLOB];

const TEST_FILE_PATTERN = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;

export function isTestFile(filename: string): boolean {
  return TEST_FILE_PATTERN.test(filename);
}
