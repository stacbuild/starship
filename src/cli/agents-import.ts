import { Array } from "effect";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

const AGENTS_FILE = "AGENTS.md";

export const CLAUDE_FILE = "CLAUDE.md";

const CLAUDE_FILES: ReadonlyArray<string> = [CLAUDE_FILE, ".claude/CLAUDE.md"];

const AGENTS_IMPORT = /(?:^|\s)@(?:\.{1,2}\/)?AGENTS\.md(?=\s|$)/;

function loadsAgents(root: string, file: string): boolean {
  const path = join(root, file);
  return (
    existsSync(path) &&
    (AGENTS_IMPORT.test(readFileSync(path, "utf8")) ||
      realpathSync(path) === realpathSync(join(root, AGENTS_FILE)))
  );
}

export function claudeLoadsAgents(root: string): boolean {
  return (
    existsSync(join(root, AGENTS_FILE)) &&
    Array.some(CLAUDE_FILES, (file) => loadsAgents(root, file))
  );
}

export function agentsImportProblem(root: string): string | undefined {
  if (!existsSync(join(root, AGENTS_FILE)) || claudeLoadsAgents(root)) {
    return undefined;
  }
  return existsSync(join(root, CLAUDE_FILE))
    ? "CLAUDE.md does not import AGENTS.md, so Claude Code never loads it; add the line `@AGENTS.md`"
    : "missing CLAUDE.md with the line `@AGENTS.md`, so Claude Code never loads AGENTS.md";
}
