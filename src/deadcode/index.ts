export {
  checkDeadCode,
  repoResolver,
  type CheckDeadCodeOptions,
  type DeadCodeFinding,
  type DeadCodeReport,
  type DeadCodeWaiver,
} from "./check.ts";
export {
  ALL_NAMES,
  findDeadCode,
  type DeadCodeGraph,
  type DeadCodeGraphOptions,
  type GraphEdge,
  type GraphEntry,
  type GraphExport,
  type GraphModule,
  type GraphReexport,
  type UnusedExport,
} from "./graph.ts";
export { DEADCODE_RULE_META, type DeadCodeRuleId } from "./meta.ts";
export {
  scanModule,
  type ScannedExport,
  type ScannedModule,
  type ScannedReference,
} from "./scan.ts";
