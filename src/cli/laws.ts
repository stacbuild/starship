import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Option, Result, Schema } from "effect";
import { compilePolicy } from "../core/index.ts";
import { loadStarshipConfig } from "../dag/index.ts";
import type { LawsDetail } from "../oracle/laws.ts";
import { lawViews, matchesPackage, renderLawsJson, renderLawsText } from "../oracle/laws.ts";
import type { LockedLaw } from "../oracle/lock.ts";
import { DEFAULT_ORACLE_LOCK_FILE, extractOracleLaws, parseOracleLock } from "../oracle/lock.ts";
import { lockWorkspaces } from "./check-reports.ts";
import { oracleLockOf } from "./packs.ts";
import type { CliResult } from "./result.ts";

export const LAWS_USAGE = [
  "Usage: starship laws [--diff] [--brief | --full | --json] [--package <name>]...",
  "",
  "Print every oracle law grouped by layer, package, and oracle file, with its status against the lock file.",
  "",
  "Options:",
  "  --diff              Print only the laws that differ from the lock file: new, changed, and removed",
  "  --brief             Print one line per law, without statements",
  "  --full              Also print each law's limits, owns entries, and file:line",
  "  --json              Print the laws as JSON",
  "  --package <name>    Keep the laws of a package, by full name or short name (accounts for @acme/accounts); repeat or comma-separate",
  "  -h, --help          Print this usage",
].join("\n");

export type LawsArgs = {
  readonly help: boolean;
  readonly diff: boolean;
  readonly json: boolean;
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
  "--help",
  "-h",
]);

function packageValues(value: string | undefined): Result.Result<ReadonlyArray<string>, string> {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return value === undefined || value.startsWith("-") || names.length === 0
    ? Result.fail("--package needs a package name")
    : Result.succeed(names);
}

export function parseLawsArgs(args: ReadonlyArray<string>): Result.Result<LawsArgs, string> {
  const flags = new Set<string>();
  const packages: Array<string> = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    index++;
    if (FLAGS.has(arg)) {
      flags.add(arg === "-h" ? "--help" : arg);
      continue;
    }
    const inline = arg.startsWith("--package=") ? arg.slice("--package=".length) : undefined;
    if (arg !== "--package" && inline === undefined) {
      return Result.fail(`Unknown argument: ${arg}`);
    }
    const value = inline ?? args[index];
    index += inline === undefined ? 1 : 0;
    const names = packageValues(value);
    if (Result.isFailure(names)) {
      return Result.fail(names.failure);
    }
    packages.push(...names.success);
  }
  if (flags.has("--brief") && flags.has("--full")) {
    return Result.fail("Pass at most one of --brief or --full");
  }
  if (flags.has("--json") && (flags.has("--brief") || flags.has("--full"))) {
    return Result.fail("--json prints every field; drop --brief and --full");
  }
  return Result.succeed({
    help: flags.has("--help"),
    diff: flags.has("--diff"),
    json: flags.has("--json"),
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

export function runLaws(args: ReadonlyArray<string>, root: string): CliResult {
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
      [
        "✗ starship laws: cannot read the oracle laws",
        ...extracted.failure.map((problem) => `  ${problem}`),
      ].join("\n"),
    );
  }
  const locked = lockedLaws(root, lockFile);
  if (Result.isFailure(locked)) {
    return failed(`✗ starship laws: ${locked.failure}`);
  }
  const kinds = new Map(
    compilePolicy(loaded.success, workspaces).workspaces.map((workspace) => [
      workspace.name,
      workspace.kind,
    ]),
  );
  const views = lawViews({
    laws: extracted.success,
    locked: locked.success,
    kindOf: (pkg) => kinds.get(pkg),
  });
  const known = [...workspaces.map((workspace) => workspace.name), ...views.map((v) => v.package)];
  const unknown = options.packages.filter(
    (filter) => !known.some((name) => matchesPackage(name, filter)),
  );
  if (unknown.length > 0) {
    return failed(`starship laws: no workspace matches --package ${unknown.join(", ")}`);
  }
  const report = {
    repo: repoName(root),
    lockFile,
    views:
      options.packages.length === 0
        ? views
        : views.filter((view) =>
            options.packages.some((filter) => matchesPackage(view.package, filter)),
          ),
    pendingOnly: options.diff,
  };
  return {
    exitCode: 0,
    stdout: options.json ? renderLawsJson(report) : renderLawsText(report, options.detail),
    stderr: "",
  };
}
