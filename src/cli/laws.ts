import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Array, Function, Option, pipe, Result, Schema, String } from "effect";
import { stripFencedCodeBlocks } from "../context/fences.ts";
import { compilePolicy } from "../core/index.ts";
import { loadStarshipConfig } from "../dag/index.ts";
import { renderLawsHtml } from "../oracle/law-html.ts";
import type { FeatureInfo, PackageFeatures } from "../oracle/law-view.ts";
import { isPending, lawViews, matchesPackage } from "../oracle/law-view.ts";
import type { LawsDetail } from "../oracle/laws.ts";
import { renderLawsJson, renderLawsText } from "../oracle/laws.ts";
import type { LockedLaw, LockWorkspace } from "../oracle/lock.ts";
import { DEFAULT_ORACLE_LOCK_FILE, extractOracleLaws, parseOracleLock } from "../oracle/lock.ts";
import { lockWorkspaces } from "./check-reports.ts";
import { packageValues } from "./package-scope.ts";
import { maxStatementCharsOf, oracleLockOf } from "./packs.ts";
import type { CliResult } from "./result.ts";

export const LAWS_USAGE = Array.join(
  [
    "Usage: starship laws [--diff] [--brief | --full | --json] [--color | --no-color] [--package <name>]...",
    "       starship laws --diff --html [--out <file>] [--package <name>]...",
    "",
    "Print every oracle law grouped by layer, package, and feature (or oracle file, in a package without features),",
    "with its status against the lock file.",
    "",
    "Options:",
    "  --diff              Print only the laws that differ from the lock file: new, changed, and removed,",
    "                      and name each law whose oracle body changed while its text did not",
    "  --html              With --diff, print a self-contained HTML page to review the pending laws in",
    "  --out <file>        Write the --html page to this file and print one line instead",
    "  --brief             Print one line per law, without statements",
    "  --full              Also print each law's limits, owns entries, and file:line, and the unchanged text of pending laws",
    "  --json              Print the laws as JSON",
    "  --color             Color the text even when stdout is not a terminal; --no-color never colors it",
    "  --package <name>    Keep the laws of a package, by full name or short name (accounts for @acme/accounts); repeat or comma-separate",
    "  -h, --help          Print this usage",
  ],
  "\n",
);

export type LawsArgs = {
  readonly help: boolean;
  readonly diff: boolean;
  readonly json: boolean;
  readonly html: boolean;
  readonly out: string | undefined;
  readonly color: boolean | undefined;
  readonly detail: LawsDetail;
  readonly packages: ReadonlyArray<string>;
};

const RootManifest = Schema.Struct({ name: Schema.optionalKey(Schema.String) });

const decodeRootManifest = Schema.decodeUnknownOption(Schema.fromJsonString(RootManifest));

const FLAGS: ReadonlySet<string> = new Set([
  "--diff",
  "--brief",
  "--full",
  "--json",
  "--html",
  "--color",
  "--no-color",
  "--help",
  "-h",
]);

const CONFLICTS: ReadonlyArray<readonly [string, ReadonlyArray<string>, string]> = [
  ["--brief", ["--full"], "Pass at most one of --brief or --full"],
  ["--json", ["--brief", "--full"], "--json prints every field; drop --brief and --full"],
  [
    "--html",
    ["--brief", "--full", "--json"],
    "--html shows every field; drop --brief, --full, and --json",
  ],
  ["--color", ["--no-color"], "Pass at most one of --color or --no-color"],
];

function flagProblem(flags: ReadonlySet<string>, out: string | undefined): string | undefined {
  const conflict = Option.getOrUndefined(
    Array.findFirst(
      CONFLICTS,
      ([flag, others]) => flags.has(flag) && Array.some(others, (other) => flags.has(other)),
    ),
  );
  if (conflict !== undefined) {
    return conflict[2];
  }
  if (flags.has("--html") && !flags.has("--diff")) {
    return "--html shows the pending laws; pass it with --diff";
  }
  return out !== undefined && !flags.has("--html")
    ? "--out names the file of the --html page; pass it with --html"
    : undefined;
}

type ValueFlag = { readonly flag: "--package" | "--out"; readonly inline: string | undefined };

function valueFlagOf(arg: string): ValueFlag | undefined {
  for (const flag of ["--package", "--out"] as const) {
    if (arg === flag) {
      return { flag, inline: undefined };
    }
    if (String.startsWith(`${flag}=`)(arg)) {
      return { flag, inline: String.slice(flag.length + 1)(arg) };
    }
  }
  return undefined;
}

export function parseLawsArgs(args: ReadonlyArray<string>): Result.Result<LawsArgs, string> {
  const flags = new Set<string>();
  const packages: Array<string> = [];
  let out: string | undefined;
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    index++;
    if (FLAGS.has(arg)) {
      flags.add(arg === "-h" ? "--help" : arg);
      continue;
    }
    const found = valueFlagOf(arg);
    if (found === undefined) {
      return Result.fail(`Unknown argument: ${arg}`);
    }
    const value = found.inline ?? args[index];
    index += found.inline === undefined ? 1 : 0;
    if (found.flag === "--out") {
      if (value === undefined || value.length === 0 || String.startsWith("-")(value)) {
        return Result.fail("--out needs a file");
      }
      out = value;
      continue;
    }
    const names = packageValues(value);
    if (Result.isFailure(names)) {
      return Result.fail(names.failure);
    }
    packages.push(...names.success);
  }
  const problem = flagProblem(flags, out);
  if (problem !== undefined) {
    return Result.fail(problem);
  }
  return Result.succeed({
    help: flags.has("--help"),
    diff: flags.has("--diff"),
    json: flags.has("--json"),
    html: flags.has("--html"),
    out,
    color: flags.has("--color") ? true : flags.has("--no-color") ? false : undefined,
    detail: flags.has("--brief") ? "brief" : flags.has("--full") ? "full" : "statement",
    packages,
  });
}

function repoName(root: string): string {
  const path = join(root, "package.json");
  const manifest = existsSync(path)
    ? Option.getOrUndefined(decodeRootManifest(readFileSync(path, "utf8")))
    : undefined;
  return manifest?.name ?? basename(root);
}

const FEATURES_SECTION = /^##[ \t]+Features[ \t]*#*[ \t]*$/im;

const SECTION_END = /^#{1,2}[ \t]/m;

const FEATURE_HEADING = /^###[ \t]+/m;

const NEXT_HEADING = /^#{4,6}[ \t]/m;

function featureOf(entry: string): ReadonlyArray<readonly [string, FeatureInfo]> {
  const [heading = "", ...lines] = String.split(entry, "\n");
  const name = String.trim(
    String.replace(/[ \t]#+[ \t]*$/, "")(String.replaceAll(/[`*]/g, "")(heading)),
  );
  const slug = pipe(
    String.toLowerCase(name),
    String.replaceAll(/[^a-z0-9]+/g, "-"),
    String.replaceAll(/^-|-$/g, ""),
  );
  const body = String.trim(String.split(Array.join(lines, "\n"), NEXT_HEADING)[0]);
  const summary = String.replaceAll(/\s+/g, " ")(String.split(body, /\n[ \t]*\n/)[0]);
  return slug.length === 0 || summary.length === 0 ? [] : [[slug, { slug, name, summary }]];
}

function glossaryFeatures(markdown: string): ReadonlyMap<string, FeatureInfo> {
  const text = stripFencedCodeBlocks(String.replaceAll("\r\n", "\n")(markdown));
  const [, after = ""] = String.split(text, FEATURES_SECTION);
  const [section] = String.split(after, SECTION_END);
  return new Map(Array.flatMap(Array.drop(String.split(section, FEATURE_HEADING), 1), featureOf));
}

function packageFeatures(root: string, workspaces: ReadonlyArray<LockWorkspace>): PackageFeatures {
  return new Map(
    Array.flatMap(workspaces, ({ name, dir }) => {
      const path = join(root, dir, "GLOSSARY.md");
      return existsSync(path)
        ? [[name, glossaryFeatures(readFileSync(path, "utf8"))] as const]
        : [];
    }),
  );
}

function lockedLaws(
  root: string,
  file: string | undefined,
): Result.Result<ReadonlyArray<LockedLaw> | undefined, string> {
  if (file === undefined) {
    return Result.succeed(undefined);
  }
  const path = join(root, file);
  if (!existsSync(path)) {
    return Result.succeed([]);
  }
  const parsed = parseOracleLock(readFileSync(path, "utf8"));
  return Result.isFailure(parsed) ? Result.fail(`${file}: ${parsed.failure}`) : parsed;
}

function failed(message: string): CliResult {
  return { exitCode: 1, stdout: "", stderr: `${message}\n` };
}

type Page = { readonly html: string; readonly pending: number; readonly bodyDrift: number };

function writePage(page: Page, path: string, lockPath: string): CliResult {
  if (path === lockPath) {
    return failed(`starship laws: --out names the lock file ${path}; pick another file`);
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, page.html);
  } catch (error) {
    return failed(
      `starship laws: cannot write ${path}: ${error instanceof Error ? error.message : globalThis.String(error)}`,
    );
  }
  const drift =
    page.bodyDrift === 0
      ? ""
      : ` and ${page.bodyDrift} oracle body change(s) without a law-text diff`;
  return {
    exitCode: 0,
    stdout: `✓ wrote the review page of ${page.pending} pending law(s)${drift} to ${path}\n`,
    stderr: "",
  };
}

export const runLaws: {
  (
    root: string,
    terminal?: { readonly cwd?: string; readonly color?: boolean },
  ): (args: ReadonlyArray<string>) => CliResult;
  (
    args: ReadonlyArray<string>,
    root: string,
    terminal?: { readonly cwd?: string; readonly color?: boolean },
  ): CliResult;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    args: ReadonlyArray<string>,
    root: string,
    terminal: { readonly cwd?: string; readonly color?: boolean } = {},
  ): CliResult => {
    const { cwd = root } = terminal;
    const parsed = parseLawsArgs(args);
    if (Result.isFailure(parsed)) {
      return failed(`${parsed.failure}\n\n${LAWS_USAGE}`);
    }
    const options = parsed.success;
    if (options.help) {
      return { exitCode: 0, stdout: `${LAWS_USAGE}\n`, stderr: "" };
    }
    const loaded = loadStarshipConfig(root);
    if (Result.isFailure(loaded)) {
      return failed(`starship laws: ${loaded.failure}`);
    }
    const lock = oracleLockOf(loaded.success);
    if (options.diff && lock === undefined) {
      return failed(
        "starship laws --diff: starship.config.ts has no Starship.oracle() pack with a lock, so there is no lock file to compare the laws with.",
      );
    }
    const lockFile = lock === undefined ? undefined : (lock.file ?? DEFAULT_ORACLE_LOCK_FILE);
    const workspaces = lockWorkspaces(root);
    const extracted = extractOracleLaws(root, workspaces, lock?.exclude ?? []);
    if (Result.isFailure(extracted)) {
      return failed(
        Array.join(
          [
            "✗ starship laws: cannot read the oracle laws",
            ...Array.map(extracted.failure, (problem) => `  ${problem}`),
          ],
          "\n",
        ),
      );
    }
    const locked = lockedLaws(root, lockFile);
    if (Result.isFailure(locked)) {
      return failed(`✗ starship laws: ${locked.failure}`);
    }
    const kinds = new Map(
      Array.map(compilePolicy(loaded.success, workspaces).workspaces, (workspace) => [
        workspace.name,
        workspace.kind,
      ]),
    );
    const views = lawViews({
      laws: extracted.success,
      locked: locked.success,
      kindOf: (pkg) => kinds.get(pkg),
      features: packageFeatures(root, workspaces),
    });
    const known = [
      ...Array.map(workspaces, (workspace) => workspace.name),
      ...Array.map(views, (v) => v.package),
    ];
    const unknown = Array.filter(
      options.packages,
      (filter) => !Array.some(known, (name) => matchesPackage(name, filter)),
    );
    if (unknown.length > 0) {
      return failed(`starship laws: no workspace matches --package ${Array.join(unknown, ", ")}`);
    }
    const shown =
      options.packages.length === 0
        ? views
        : Array.filter(views, (view) =>
            Array.some(options.packages, (filter) => matchesPackage(view.package, filter)),
          );
    const pending = Array.filter(shown, isPending).length;
    const report = {
      repo: repoName(root),
      lockFile,
      views: shown,
      pendingOnly: options.diff,
      pendingElsewhere: Array.filter(views, isPending).length - pending,
      maxStatementChars: maxStatementCharsOf(loaded.success),
    };
    if (options.html && options.out !== undefined) {
      return writePage(
        {
          html: renderLawsHtml(report),
          pending,
          bodyDrift: Array.filter(shown, (view) => view.bodyChanged).length,
        },
        resolve(cwd, options.out),
        resolve(root, lockFile ?? DEFAULT_ORACLE_LOCK_FILE),
      );
    }
    const color = options.color ?? terminal.color ?? false;
    return {
      exitCode: 0,
      stdout: options.html
        ? renderLawsHtml(report)
        : options.json
          ? renderLawsJson(report)
          : renderLawsText(report, { detail: options.detail, color }),
      stderr: "",
    };
  },
);
