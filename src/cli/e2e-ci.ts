type Scripts = Readonly<Record<string, string>>;

type E2eRunner = {
  readonly name: string;
  readonly dir: string;
  readonly scripts: Scripts;
};

type LineTest = (line: string) => boolean;

const WORKFLOW_FILE =
  /^(?:\.(?:github|depot)\/workflows\/[^/]+\.ya?ml|\.source\/workflows\/.+\.[cm]?[jt]s)$/;

const COMMENT = /(?:^|\s)(?:#|\/\/).*$/;

const EXCLUDED_FILTER = /(?:--filter|-F)[=\s]*(["']?)!\S+\1/g;

const FILTER = /(?:--filter|-F)[=\s]/;

const EVERY_WORKSPACE = /(?:--filter|-F)[=\s](["']?)\*\1(?=\s|$)|--workspaces\b/;

const E2E_RUN =
  /(?<![\w@/.-])e2e\s+run\b|\b(?:bunx|npx|bun x|pnpm exec)\s+(?:--\S+\s+)*e2e(?![\w/:.-])/;

const E2E_ACTION = /\buses:\s*\S*\be2e\b/;

const TURBO = /\bturbo\b/;

export function isCiWorkflow(file: string): boolean {
  return WORKFLOW_FILE.test(file);
}

function anyOf(words: ReadonlyArray<string>): string {
  return `(?:${words.map((word) => word.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`)).join("|")})`;
}

function wordTest(words: ReadonlyArray<string>, before = ""): LineTest {
  const pattern = new RegExp(`${before}(?<![\\w@/:.-])${anyOf(words)}(?![\\w/:.-])`);
  return (line) => words.length > 0 && pattern.test(line);
}

function scriptCallTest(scripts: ReadonlyArray<string>): LineTest {
  return wordTest(scripts, String.raw`\b(?:(?:bun|npm|pnpm|yarn)\s+run|yarn|pnpm)\s+(?:-\S+\s+)*`);
}

function commandLines(text: string): ReadonlyArray<string> {
  return text
    .replaceAll(/\\\n\s*/g, " ")
    .split("\n")
    .map((line) => line.replace(COMMENT, ""));
}

function testScriptsOf(scripts: Scripts): ReadonlyArray<string> {
  return Object.entries(scripts).flatMap(([name, body]) =>
    /^test\b|\be2e\b/.test(name) || E2E_RUN.test(body) ? [name] : [],
  );
}

function runnerLineTest({ name, dir, scripts }: E2eRunner): LineTest {
  const testScripts = testScriptsOf(scripts);
  const workspace = new RegExp(`(?<![\\w@/-])(?:\\./)?${anyOf([name, dir])}(?![\\w-])`);
  const namesTest = wordTest(["test", ...testScripts]);
  const namesScript = wordTest(testScripts);
  return (line) => {
    const excluded = [...line.matchAll(EXCLUDED_FILTER)].map(([filter]) => filter).join(" ");
    const command = line.replaceAll(EXCLUDED_FILTER, " ");
    const everyWorkspace =
      !workspace.test(excluded.replaceAll("!", " ")) &&
      (EVERY_WORKSPACE.test(command) || (TURBO.test(command) && !FILTER.test(command)));
    return (
      E2E_RUN.test(command) ||
      E2E_ACTION.test(command) ||
      (workspace.test(command) && namesTest(command.replace(workspace, " "))) ||
      (everyWorkspace && namesScript(command))
    );
  };
}

function rootScriptsThatRun(scripts: Scripts, runs: LineTest): ReadonlyArray<string> {
  const found = new Set<string>();
  let before = -1;
  while (found.size > before) {
    before = found.size;
    const callsFound = scriptCallTest([...found]);
    for (const [name, body] of Object.entries(scripts)) {
      if (commandLines(body).some((line) => runs(line) || callsFound(line))) {
        found.add(name);
      }
    }
  }
  return [...found];
}

export function ciRunsE2e(
  workflows: ReadonlyArray<string>,
  rootScripts: Scripts,
  runner: E2eRunner,
): boolean {
  const runs = runnerLineTest(runner);
  const callsRoot = scriptCallTest(rootScriptsThatRun(rootScripts, runs));
  const callsWorkspace = scriptCallTest(testScriptsOf(runner.scripts));
  const entersWorkspace = new RegExp(
    `(?:\\b(?:working-directory|cwd)\\s*:\\s*|\\bcd\\s+)["']?(?:\\./)?${anyOf([runner.dir])}(?![\\w-])`,
  );
  return workflows.some((text) => {
    const lines = commandLines(text);
    const inWorkspace = lines.some((line) => entersWorkspace.test(line));
    return lines.some(
      (line) => runs(line) || callsRoot(line) || (inWorkspace && callsWorkspace(line)),
    );
  });
}
