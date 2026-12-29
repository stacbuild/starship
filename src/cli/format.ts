import { Array, Function, String } from "effect";
import type { RuleMeta } from "../core/index.ts";
import { bunVersionProblem } from "../lint/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { skillDirectories } from "./skills.ts";

export const FORMAT_RULE_META = {
  "starship/unformatted": {
    id: "starship/unformatted",
    why: "One formatter with one config keeps layout out of every diff and review.",
    ways: [
      {
        safety: "safe",
        text: "Run `bun fmt --no-script --ignore-pattern='.agents/skills/**' --ignore-pattern='.claude/skills/**' --ignore-pattern='.codex/skills/**'` at the repository root and commit the result. A plain `bun fmt` can rewrite the skill copies, and then `starship/skill-copies` fails.",
      },
      {
        safety: "care",
        text: "List generated files in `ignorePatterns` of the `[fmt]` section in `bunfig.toml`. Add `.agents/skills/**`, `.claude/skills/**`, and `.codex/skills/**` there to keep a plain `bun fmt` out of the skill copies.",
      },
    ],
    example: {
      finding: "packages/model/src/order.ts needs formatting",
      fixed: "the command rewrites packages/model/src/order.ts and leaves .agents/skills as it is",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

const skillPatterns = (root: string): ReadonlyArray<string> =>
  Array.map(skillDirectories(root), (dir) => `${dir}/**`);

const formatCommand = (root: string): string =>
  Array.join(
    [
      "bun fmt --no-script",
      ...Array.map(skillPatterns(root), (pattern) => `--ignore-pattern='${pattern}'`),
    ],
    " ",
  );

export type FormatRun = {
  readonly exitCode: number;
  readonly files: ReadonlyArray<string>;
  readonly problem: string;
};

const FORMAT_ARGS: ReadonlyArray<string> = [
  "fmt",
  "--no-script",
  "--check",
  "--no-error-on-unmatched-pattern",
];

export async function checkFormat(root: string): Promise<FormatRun> {
  const unsupported = bunVersionProblem(Bun.version);
  if (unsupported !== undefined) {
    return { exitCode: 2, files: [], problem: unsupported };
  }
  const ignored = Array.map(skillPatterns(root), (pattern) => `--ignore-pattern=${pattern}`);
  const child = Bun.spawn([process.execPath, ...FORMAT_ARGS, ...ignored], {
    cwd: root,
    env: { ...process.env, BUN_BE_BUN: "1" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    exitCode,
    files:
      exitCode === 0
        ? []
        : Array.filter(String.split(stdout, "\n"), (line) => String.trim(line) !== ""),
    problem: exitCode > 1 ? String.trim(stderr) : "",
  };
}

export const runFormatCheck: {
  (io: OracleIo): (root: string) => Promise<number>;
  (root: string, io: OracleIo): Promise<number>;
} = Function.dual(2, async (root: string, io: OracleIo): Promise<number> => {
  const { exitCode, files, problem } = await checkFormat(root);
  if (exitCode === 0) {
    io.stdout("✓ format: every file is formatted\n");
    return 0;
  }
  io.stdout(
    Array.join(
      [
        ...(files.length === 0
          ? []
          : [
              `✗ format: ${files.length} file(s) need formatting; run \`${formatCommand(root)}\``,
              ...Array.map(files, (file) => `    ${file}`),
            ]),
        ...(problem === "" ? [] : [`✗ format: bun fmt cannot check every file\n${problem}`]),
        "",
      ],
      "\n",
    ),
  );
  return exitCode;
});
