import { allowedPaths } from "./rules/allowed-paths.ts";
import type { RuleDefinition } from "./rules/ast.ts";
import { boundaryImports } from "./rules/boundaries.ts";
import {
  e2eNoBlindSleeps,
  e2eNoInternalImports,
  e2eNoPlaywright,
  e2eNoRetries,
} from "./rules/e2e.ts";
import { noDbReexport } from "./rules/db-reexports.ts";
import { consistentTypeDefinitions } from "./rules/type-definitions.ts";
import { maxLinesPerFunction } from "./rules/function-lines.ts";
import { noAmbientEnv } from "./rules/env.ts";
import { externalImports } from "./rules/external-imports.ts";
import { noJunkDrawerFiles } from "./rules/file-names.ts";
import { fileSize } from "./rules/file-size.ts";
import { adapterBranches, adapterImports, adapterIo, ioImports } from "./rules/io-walls.ts";
import { oraclePurity } from "./rules/oracle-purity.ts";
import { driverIo } from "./rules/driver-io.ts";
import { pageScriptIsolation } from "./rules/page-scripts.ts";
import { requireParserTests } from "./rules/parser-tests.ts";
import { requireReadTests } from "./rules/read-tests.ts";
import { requireSchemaTests, schemaModuleOnly } from "./rules/schema-modules.ts";
import { noProseComments } from "./rules/prose.ts";
import { noPureModulesInShell } from "./rules/pure-modules.ts";
import { noQuarantinedImports } from "./rules/quarantine.ts";
import { contractBoundary, noTestImports } from "./rules/test-imports.ts";
import {
  noDomRenderTests,
  noInlineLintDisableInTests,
  noModuleMock,
  noRealTimersInTests,
  noSnapshotTests,
  noSourceReadsInTests,
  noTestDoubles,
} from "./rules/tests.ts";
import { noVitest } from "./rules/no-vitest.ts";
import { runtimeTargets } from "./rules/runtime-targets.ts";
import { thinShell } from "./rules/thin-shell.ts";
import { validatorNotFunction } from "./rules/validator.ts";
import { importZone } from "./rules/zones.ts";

export type {
  AstComment,
  AstNode,
  RuleContext,
  RuleDefinition,
  RuleListener,
  RuleReport,
  RuleSourceCode,
  SourceLocation,
  SourcePosition,
} from "./rules/ast.ts";
export { clearQuarantineCache } from "./rules/quarantine.ts";

export type StarshipLintPlugin = {
  readonly meta: {
    readonly name: string;
  };
  readonly rules: Readonly<Record<string, RuleDefinition>>;
};

export const starshipPlugin: StarshipLintPlugin = {
  meta: {
    name: "starship",
  },
  rules: {
    "no-module-mock": noModuleMock,
    "no-real-timers-in-tests": noRealTimersInTests,
    "no-source-reads-in-tests": noSourceReadsInTests,
    "no-inline-lint-disable-in-tests": noInlineLintDisableInTests,
    "no-quarantined-imports": noQuarantinedImports,
    "no-prose-comments": noProseComments,
    "boundary-imports": boundaryImports,
    "import-zone": importZone,
    "allowed-paths": allowedPaths,
    "validator-not-function": validatorNotFunction,
    "external-imports": externalImports,
    "no-ambient-env": noAmbientEnv,
    "no-junk-drawer-files": noJunkDrawerFiles,
    "file-size": fileSize,
    "thin-shell": thinShell,
    "max-lines-per-function": maxLinesPerFunction,
    "consistent-type-definitions": consistentTypeDefinitions,
    "no-pure-modules-in-shell": noPureModulesInShell,
    "io-imports": ioImports,
    "no-db-reexport": noDbReexport,
    "runtime-targets": runtimeTargets,
    "adapter-imports": adapterImports,
    "adapter-io": adapterIo,
    "adapter-branches": adapterBranches,
    "driver-io": driverIo,
    "page-script-isolation": pageScriptIsolation,
    "no-test-doubles": noTestDoubles,
    "no-snapshot-tests": noSnapshotTests,
    "no-dom-render-tests": noDomRenderTests,
    "no-vitest": noVitest,
    "contract-boundary": contractBoundary,
    "require-parser-tests": requireParserTests,
    "require-read-tests": requireReadTests,
    "require-schema-tests": requireSchemaTests,
    "schema-module-only": schemaModuleOnly,
    "no-test-imports": noTestImports,
    "oracle-purity": oraclePurity,
    "e2e-no-retries": e2eNoRetries,
    "e2e-no-blind-sleeps": e2eNoBlindSleeps,
    "e2e-no-internal-imports": e2eNoInternalImports,
    "e2e-no-playwright": e2eNoPlaywright,
  },
};

export default starshipPlugin;
