import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Option, Result, Schema } from "effect";
import type {
  CommandRun,
  SunsetEvaluation,
  SunsetFinding,
  SunsetImportWaiver,
  SunsetLintOverride,
  SunsetWaivers,
} from "./evaluate.ts";
import { evaluateSunsets, normalizeRepoPath, sunsetWaivers } from "./evaluate.ts";
import type { Sunset } from "./schema.ts";
import { SunsetsFile } from "./schema.ts";

export const DEFAULT_SUNSETS_FILE = "sunsets.yaml";

export type CheckSunsetsOptions = {
  readonly today: string;
  readonly file?: string;
  readonly runCommands?: boolean;
  readonly warnDue?: boolean;
};

const RootManifest = Schema.Struct({
  packageManager: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  workspaces: Schema.optionalKey(
    Schema.Union([
      Schema.Array(Schema.String),
      Schema.Struct({ packages: Schema.optionalKey(Schema.Array(Schema.String)) }),
    ]),
  ),
});

type RootManifest = typeof RootManifest.Type;

const PackageVersionManifest = Schema.Struct({
  version: Schema.String,
});

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SKIPPED_DIRS = new Set([".git", "node_modules", ".turbo", ".output", ".wrangler", ".entire"]);

function readManifest(dir: string): RootManifest | undefined {
  const manifestPath = join(dir, "package.json");
  if (!existsSync(manifestPath)) {
    return undefined;
  }
  return Option.getOrUndefined(
    Schema.decodeOption(Schema.fromJsonString(RootManifest))(readFileSync(manifestPath, "utf8")),
  );
}

function installedVersion(dir: string, name: string): string | undefined {
  const installedManifest = join(dir, "node_modules", ...name.split("/"), "package.json");
  if (!existsSync(installedManifest)) {
    return undefined;
  }
  const installed = Option.getOrUndefined(
    Schema.decodeOption(Schema.fromJsonString(PackageVersionManifest))(
      readFileSync(installedManifest, "utf8"),
    ),
  );
  return installed !== undefined && EXACT_SEMVER.test(installed.version)
    ? installed.version
    : undefined;
}

function pinnedVersion(manifest: RootManifest | undefined, name: string): string | undefined {
  const pinned = manifest?.dependencies?.[name] ?? manifest?.devDependencies?.[name];
  return pinned !== undefined && EXACT_SEMVER.test(pinned) ? pinned : undefined;
}

function isPatternList(
  workspaces: NonNullable<RootManifest["workspaces"]>,
): workspaces is ReadonlyArray<string> {
  return Array.isArray(workspaces);
}

function workspaceDirs(
  root: string,
  manifest: RootManifest | undefined,
  repoFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const workspaces = manifest?.workspaces;
  const patterns =
    workspaces === undefined
      ? []
      : isPatternList(workspaces)
        ? workspaces
        : (workspaces.packages ?? []);
  const includes: Array<Bun.Glob> = [];
  const excludes: Array<Bun.Glob> = [];
  for (const raw of patterns) {
    const pattern = normalizeRepoPath(raw.trim());
    if (pattern.startsWith("!")) {
      excludes.push(new Bun.Glob(`${normalizeRepoPath(pattern.slice(1))}/package.json`));
    } else if (pattern.length > 0) {
      includes.push(new Bun.Glob(`${pattern}/package.json`));
    }
  }
  return repoFiles.flatMap((file) =>
    includes.some((glob) => glob.match(file)) && !excludes.some((glob) => glob.match(file))
      ? [join(root, dirname(file))]
      : [],
  );
}

function readPackageVersions(
  root: string,
  name: string,
  repoFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const manifest = readManifest(root);
  if (name === "bun") {
    const ver = manifest?.packageManager?.startsWith("bun@")
      ? manifest.packageManager.slice("bun@".length)
      : undefined;
    return ver !== undefined && EXACT_SEMVER.test(ver) ? [ver] : [];
  }

  const rootVersion = installedVersion(root, name) ?? pinnedVersion(manifest, name);
  if (rootVersion !== undefined) {
    return [rootVersion];
  }
  const versions = new Set<string>();
  for (const dir of workspaceDirs(root, manifest, repoFiles)) {
    const version = installedVersion(dir, name) ?? pinnedVersion(readManifest(dir), name);
    if (version !== undefined) {
      versions.add(version);
    }
  }
  return [...versions].toSorted((a, b) => Bun.semver.order(a, b));
}

function listRepoFiles(root: string): ReadonlyArray<string> {
  if (existsSync(join(root, ".git"))) {
    const git = Bun.spawnSync(
      ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: root,
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    if (git.exitCode === 0) {
      return git.stdout
        .toString("utf8")
        .split("\0")
        .filter((entry) => entry.length > 0 && existsSync(join(root, entry)))
        .map((entry) => entry.replaceAll("\\", "/"));
    }
  }

  const out: Array<string> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          walk(full);
        }
      } else if (entry.isFile()) {
        out.push(relative(root, full).replaceAll("\\", "/"));
      }
    }
  };
  walk(root);
  return out;
}

function parseSunsetsFile(
  root: string,
  file: string,
): Result.Result<ReadonlyArray<Sunset>, SunsetFinding> {
  const filePath = join(root, file);
  if (!existsSync(filePath)) {
    return Result.fail({
      level: "fail",
      kind: "schema",
      id: file,
      detail: "missing",
      handoff: `Create \`${file}\` (write \`[]\` explicitly when no workarounds exist); \`starship init\` scaffolds the default \`${DEFAULT_SUNSETS_FILE}\`.`,
    });
  }

  let parsed: unknown;
  try {
    const raw = readFileSync(filePath, "utf8");
    if (raw.trim().length === 0) {
      return Result.fail({
        level: "fail",
        kind: "schema",
        id: file,
        detail: "empty file (write `[]` explicitly when no workarounds exist)",
      });
    }
    parsed = Bun.YAML.parse(raw);
  } catch (error) {
    return Result.fail({
      level: "fail",
      kind: "schema",
      id: file,
      detail: `invalid YAML: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  const decoded = Schema.decodeUnknownResult(SunsetsFile)(parsed, { onExcessProperty: "error" });
  if (Result.isFailure(decoded)) {
    return Result.fail({
      level: "fail",
      kind: "schema",
      id: file,
      detail: `schema mismatch: ${decoded.failure.message}`,
    });
  }

  return Result.succeed(decoded.success);
}

function declaredWaivers(root: string, file: string): SunsetWaivers {
  if (!existsSync(join(root, file))) {
    return sunsetWaivers([]);
  }
  const parsed = parseSunsetsFile(root, file);
  if (Result.isFailure(parsed)) {
    throw new Error(
      `${file} is invalid, so Starship cannot read its waivers: ${parsed.failure.detail}. Fix ${file} (quote rule ids that start with @, such as "@nkzw/no-instanceof") and run \`starship check\`.`,
    );
  }
  return sunsetWaivers(parsed.success);
}

export function sunsetImportWaivers(
  root: string,
  file: string = DEFAULT_SUNSETS_FILE,
): ReadonlyArray<SunsetImportWaiver> {
  return declaredWaivers(root, file).imports;
}

export function sunsetLintOverrides(
  root: string,
  file: string = DEFAULT_SUNSETS_FILE,
): ReadonlyArray<SunsetLintOverride> {
  return declaredWaivers(root, file).lintOverrides;
}

export function sunsetOwnershipWaivers(
  root: string,
  file: string = DEFAULT_SUNSETS_FILE,
): ReadonlyArray<string> {
  return declaredWaivers(root, file).ownershipPaths;
}

export function quarantinedPaths(
  root: string,
  file: string = DEFAULT_SUNSETS_FILE,
): ReadonlyArray<string> {
  return declaredWaivers(root, file).quarantinedPaths;
}

function runCommand(root: string, run: string): CommandRun {
  const result = Bun.spawnSync(["sh", "-c", run], {
    cwd: root,
    stdout: "ignore",
    stderr: "pipe",
    timeout: 30_000,
  });
  return {
    exitCode: result.exitCode,
    signalCode: result.signalCode === undefined ? null : String(result.signalCode),
    stderr: result.stderr.toString("utf8"),
  };
}

export function checkSunsets(root: string, options: CheckSunsetsOptions): SunsetEvaluation {
  const parsed = parseSunsetsFile(root, options.file ?? DEFAULT_SUNSETS_FILE);
  if (Result.isFailure(parsed)) {
    return {
      count: 0,
      entries: [],
      findings: [parsed.failure],
      active: [],
      waivers: sunsetWaivers([]),
    };
  }
  const entries = parsed.success;
  const repoFiles = entries.length > 0 ? listRepoFiles(root) : [];
  return evaluateSunsets(entries, {
    today: options.today,
    warnDue: options.warnDue === true,
    trackedFiles: repoFiles,
    glob: (pattern) => {
      const glob = new Bun.Glob(pattern);
      return (path) => glob.match(path);
    },
    versions: (name) => readPackageVersions(root, name, repoFiles),
    satisfies: (version, range) => Bun.semver.satisfies(version, range),
    runCommand: options.runCommands === false ? undefined : (run) => runCommand(root, run),
  });
}
