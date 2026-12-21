import { TEST_FILES_GLOB, TESTKIT_FILES_GLOB } from "../core/index.ts";

export {
  CONTRACT_FILES_GLOB,
  E2E_FILES_GLOB,
  isContractFile,
  isE2eFile,
  isOracleFile,
  isProductionFile,
  isTestFile,
  isTestkitFile,
  isTestSupportFile,
  ORACLE_FILES_GLOB,
  TEST_FILES_GLOB,
  TEST_KINDS,
  TESTKIT_FILES_GLOB,
  testKindOf,
} from "../core/index.ts";

export const TEST_FILES: ReadonlyArray<string> = [TEST_FILES_GLOB];

export const TEST_SUPPORT_FILES: ReadonlyArray<string> = [TEST_FILES_GLOB, TESTKIT_FILES_GLOB];
