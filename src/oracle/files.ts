export {
  CONTRACT_FILES_GLOB,
  E2E_FILES_GLOB,
  isContractFile,
  isDeclarationFile,
  isE2eFile,
  isOracleFile,
  isProductionFile,
  isSourceFile,
  isTestFile,
  isTestkitFile,
  isTestSupportFile,
  ORACLE_FILES_GLOB,
  SOURCE_EXTENSIONS,
  TEST_FILES_GLOB,
  TEST_KINDS,
  TESTKIT_FILES_GLOB,
  testKindOf,
} from "../core/index.ts";
export type { TestKind } from "../core/index.ts";

export const SKIPPED_DIRS: ReadonlyArray<string> = ["node_modules", "dist", "build", "coverage"];
