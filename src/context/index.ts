export type { MarkdownWaiver } from "./allowed-markdown.ts";
export {
  checkContext,
  INIT_TEMPLATE_PLACEHOLDERS,
  glossaryPath,
  needsGlossaryDoc,
  workspaceWaiver,
  type CheckContextOptions,
  type ContextFinding,
  type ContextReport,
  type WorkspaceWaiver,
} from "./check.ts";
export {
  CONTEXT_RULE_META,
  PROSE_RULE_META,
  type ContextRuleId,
  type ProseRuleId,
} from "./meta.ts";
export {
  checkProse,
  type CheckProseOptions,
  type ProseFinding,
  type ProseReport,
} from "./prose.ts";
