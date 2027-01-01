import { Array, Option, String } from "effect";
import { matchGlobWithin } from "./glob.ts";
import { SHELL_KINDS } from "./schema.ts";
import type { StarshipKind } from "./schema.ts";

export const TEST_KINDS = ["oracle", "contract", "e2e"] as const;

export type TestKind = (typeof TEST_KINDS)[number];

export const SOURCE_EXTENSIONS: ReadonlyArray<string> = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "mts",
  "cts",
  "mjs",
  "cjs",
];

const anyCase = (word: string): string =>
  Array.join(
    Array.map(
      String.split(word, ""),
      (char) => `[${String.toLowerCase(char)}${String.toUpperCase(char)}]`,
    ),
    "",
  );

const EXTENSION_GLOB = `{${Array.join(Array.map(SOURCE_EXTENSIONS, anyCase), ",")}}`;

const kindGlob = (kind: TestKind): string =>
  `**/*.${anyCase(kind)}.${anyCase("test")}.${EXTENSION_GLOB}`;

export const TEST_FILES_GLOB = `**/*{.,_}{${anyCase("test")},${anyCase("spec")}}.${EXTENSION_GLOB}`;

export const ORACLE_FILES_GLOB = kindGlob("oracle");

export const CONTRACT_FILES_GLOB = kindGlob("contract");

export const E2E_FILES_GLOB = kindGlob("e2e");

export const TESTKIT_FILES_GLOB = `**/*.${anyCase("testkit")}.${EXTENSION_GLOB}`;

const EXTENSION = "(?:[cm]?[jt]s|[jt]sx)";

const kindPattern = (kind: TestKind): RegExp =>
  new RegExp(`\\.${kind}\\.test\\.${EXTENSION}$`, "i");

const KIND_PATTERNS: ReadonlyArray<readonly [TestKind, RegExp]> = Array.map(TEST_KINDS, (kind) => [
  kind,
  kindPattern(kind),
]);

const TEST_FILE_PATTERN = new RegExp(`[._](?:test|spec)\\.${EXTENSION}$`, "i");

const TESTKIT_FILE_PATTERN = new RegExp(`\\.testkit\\.${EXTENSION}$`, "i");

const SOURCE_FILE_PATTERN = new RegExp(`\\.${EXTENSION}$`, "i");

const DECLARATION_FILE_PATTERN = new RegExp(`\\.d\\.${EXTENSION}$`, "i");

export function isTestFile(path: string): boolean {
  return TEST_FILE_PATTERN.test(path);
}

export function testKindOf(path: string): TestKind | "generic" | undefined {
  return isTestFile(path)
    ? (Option.getOrUndefined(
        Array.findFirst(KIND_PATTERNS, ([, pattern]) => pattern.test(path)),
      )?.[0] ?? "generic")
    : undefined;
}

export function isOracleFile(path: string): boolean {
  return testKindOf(path) === "oracle";
}

export function isContractFile(path: string): boolean {
  return testKindOf(path) === "contract";
}

export function isE2eFile(path: string): boolean {
  return testKindOf(path) === "e2e";
}

export function isTestkitFile(path: string): boolean {
  return TESTKIT_FILE_PATTERN.test(path);
}

export function isTestSupportFile(path: string): boolean {
  return isTestFile(path) || isTestkitFile(path);
}

export function isDeclarationFile(path: string): boolean {
  return DECLARATION_FILE_PATTERN.test(path);
}

export function isSourceFile(path: string): boolean {
  return SOURCE_FILE_PATTERN.test(path) && !isDeclarationFile(path);
}

export function isProductionFile(path: string): boolean {
  return isSourceFile(path) && !isTestSupportFile(path);
}

export type TestPlacementInput = {
  readonly kind: StarshipKind;
  readonly fileRelative: string;
  readonly uiServerPaths?: ReadonlyArray<string> | undefined;
  readonly checkUiBrowserPureModules?: boolean | undefined;
  readonly domainReads?: boolean | undefined;
  readonly sharedSchemas?: boolean | undefined;
  readonly vendorParsers?: boolean | undefined;
  readonly vendorDrivers?: boolean | undefined;
  readonly isE2eWorkspace?: boolean | undefined;
};

export type TestPlacementReason =
  | "generic-name"
  | "oracle-disallowed"
  | "contract-disallowed"
  | "e2e-disallowed"
  | "non-e2e-in-e2e-workspace";

export type TestPlacement =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: TestPlacementReason;
      readonly detail: string;
    };

const ALLOWED: TestPlacement = { allowed: true };

const ADAPTER_PATHS: ReadonlyArray<string> = ["src/repo", "src/http"];

const domainPaths = ({ domainReads }: TestPlacementInput): ReadonlyArray<string> => [
  ...ADAPTER_PATHS,
  ...(domainReads === true ? ["src/reads"] : []),
];

const vendorPaths = ({
  vendorParsers,
  vendorDrivers,
}: TestPlacementInput): ReadonlyArray<string> => [
  ...ADAPTER_PATHS,
  ...(vendorParsers === true ? ["src/parsers"] : []),
  ...(vendorDrivers === true ? ["src/drivers"] : []),
];

function contractPaths(input: TestPlacementInput): ReadonlyArray<string> | undefined {
  switch (input.kind) {
    case "service":
    case "platform":
    case "tooling":
      return undefined;
    case "ui":
      return input.checkUiBrowserPureModules === true ? (input.uiServerPaths ?? []) : undefined;
    case "domain":
      return domainPaths(input);
    case "vendor":
      return vendorPaths(input);
    case "shared":
      return input.sharedSchemas === true ? ["src/schemas"] : [];
  }
}

const ORACLE_OR_CONTRACT_ADVICE =
  "rename it to <name>.oracle.test.<ext> or <name>.contract.test.<ext>";

const KIND_TEST_ADVICE: Readonly<Record<StarshipKind, string>> = {
  service:
    "rename it to <name>.contract.test.<ext>, or move pure logic into a package that owns oracle tests",
  ui: "rename it to <name>.contract.test.<ext>, or move pure business logic into a package that owns oracle tests",
  shared: "rename it to <name>.oracle.test.<ext>",
  domain: ORACLE_OR_CONTRACT_ADVICE,
  vendor: ORACLE_OR_CONTRACT_ADVICE,
  platform: ORACLE_OR_CONTRACT_ADVICE,
  tooling: ORACLE_OR_CONTRACT_ADVICE,
};

const UI_SERVER_ADVICE =
  "rename it to <name>.contract.test.<ext> under ui.serverPaths, or move pure logic into a package that owns oracle tests";

const BROWSER_ONLY_ADVICE =
  "this ui workspace has no ui.serverPaths and holds no tests, so move pure logic into a shared package that owns oracle tests, or drive the page from an E2E workspace";

function renameAdvice(input: TestPlacementInput): string {
  if (input.kind === "ui" && input.checkUiBrowserPureModules === true) {
    return (input.uiServerPaths ?? []).length === 0 ? BROWSER_ONLY_ADVICE : UI_SERVER_ADVICE;
  }
  return input.kind === "shared" && input.sharedSchemas === true
    ? ORACLE_OR_CONTRACT_ADVICE
    : KIND_TEST_ADVICE[input.kind];
}

function contractPlacement(input: TestPlacementInput): TestPlacement {
  const paths = contractPaths(input);
  const file = input.fileRelative;
  if (paths === undefined || Array.some(paths, (path) => matchGlobWithin(path, file))) {
    return ALLOWED;
  }
  return {
    allowed: false,
    reason: "contract-disallowed",
    detail:
      paths.length === 0
        ? `${file} is a contract test, and this ${input.kind} workspace allows none`
        : `${file} is a contract test outside ${Array.join(paths, ", ")}, where a ${input.kind} workspace keeps its contract tests`,
  };
}

export function evaluateTestPlacement(input: TestPlacementInput): TestPlacement {
  const kind = testKindOf(input.fileRelative);
  const file = input.fileRelative;
  if (kind === undefined || (input.isE2eWorkspace === true && kind === "e2e")) {
    return ALLOWED;
  }
  if (input.isE2eWorkspace === true) {
    return {
      allowed: false,
      reason: "non-e2e-in-e2e-workspace",
      detail: `${file} is a ${kind} test in an E2E workspace, which holds *.e2e.test.* files only`,
    };
  }
  switch (kind) {
    case "generic":
      return {
        allowed: false,
        reason: "generic-name",
        detail: `${file} names no test kind: ${renameAdvice(input)}`,
      };
    case "e2e":
      return {
        allowed: false,
        reason: "e2e-disallowed",
        detail: `${file} is an e2e test in a ${input.kind} workspace that Starship.e2e() does not list`,
      };
    case "oracle":
      return SHELL_KINDS.includes(input.kind)
        ? {
            allowed: false,
            reason: "oracle-disallowed",
            detail: `${file} is an oracle test, and a ${input.kind} workspace holds none: move the pure logic and its laws into a domain, vendor, platform, or shared package`,
          }
        : ALLOWED;
    case "contract":
      return contractPlacement(input);
  }
}
