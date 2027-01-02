import { Array, Option } from "effect";
import { matchGlobWithin } from "../../core/index.ts";
import type { ContractTest, ContractWorkspace } from "./contract-scans.ts";
import { DATABASE, liveIoOf, loadedProductionFiles } from "./contract-scans.ts";

const isUiServerPath = ({ uiServerPaths }: ContractWorkspace, fileRelative: string): boolean =>
  Array.some(uiServerPaths ?? [], (path) => matchGlobWithin(path, fileRelative));

export const isUiBrowserTest = ({ options, workspace, fileRelative }: ContractTest): boolean =>
  workspace.kind === "ui" &&
  options.checkUiBrowserPureModules !== true &&
  !isUiServerPath(workspace, fileRelative);

export function uiBrowserTestProblem(contract: ContractTest): string | undefined {
  const { scans, options, workspace } = contract;
  const loaded = loadedProductionFiles(contract);
  const server = Option.getOrUndefined(
    Array.findFirst(loaded, (path) => isUiServerPath(workspace, path)),
  );
  if (server !== undefined) {
    return `it or a testkit it imports loads the server file ${server}; move a contract test of server code under ui.serverPaths, where it reaches a real boundary`;
  }
  const database = liveIoOf({ scans, options, classes: DATABASE });
  if (database !== undefined) {
    return `reaches the database (${database.name}); a browser ui contract test checks browser modules, not the database`;
  }
  return loaded.length > 0
    ? undefined
    : `neither it nor a testkit it imports loads a browser production file of ${workspace.name}`;
}
