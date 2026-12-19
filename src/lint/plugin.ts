import { allowedPaths } from "./rules/allowed-paths.ts";
import type { RuleDefinition } from "./rules/ast.ts";
import { boundaryImports } from "./rules/boundaries.ts";
import { noAmbientEnv } from "./rules/env.ts";
import { externalImports } from "./rules/external-imports.ts";
import { noJunkDrawerFiles } from "./rules/file-names.ts";
import { fileSize } from "./rules/file-size.ts";
import { noEmDash, noProseComments } from "./rules/prose.ts";
import { noQuarantinedImports } from "./rules/quarantine.ts";
import {
  noInlineLintDisableInTests,
  noModuleMock,
  noRealTimersInTests,
  noSourceReadsInTests,
} from "./rules/tests.ts";
import { thinShell } from "./rules/thin-shell.ts";
import { validatorNotFunction } from "./rules/validator.ts";
import { importZones } from "./rules/zones.ts";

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
    "no-em-dash": noEmDash,
    "no-prose-comments": noProseComments,
    "boundary-imports": boundaryImports,
    "import-zones": importZones,
    "allowed-paths": allowedPaths,
    "validator-not-function": validatorNotFunction,
    "external-imports": externalImports,
    "no-ambient-env": noAmbientEnv,
    "no-junk-drawer-files": noJunkDrawerFiles,
    "file-size": fileSize,
    "thin-shell": thinShell,
  },
};

export default starshipPlugin;
