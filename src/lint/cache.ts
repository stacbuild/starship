import { Function, Result, Schema, String } from "effect";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OxlintConfig } from "./oxlint-types.ts";
import { relocateOxlintConfig } from "./relocate.ts";

export const GENERATED_LINT_DIR = "node_modules/.starship";
export const DEFAULT_CACHE_MAX_AGE_MS = 60_000;

const MANAGED_CACHE_FILE = /^(?:oxlint-[0-9a-f]+\.json|\.oxlint-.+\.tmp)$/;

export type GeneratedLintConfig = {
  readonly root: string;
  readonly configPath: string;
  readonly ignoreFlags: ReadonlyArray<string>;
  readonly typeAware?: boolean;
  readonly cleanup?: () => void;
};

export type WriteLintConfigCacheOptions = {
  readonly allowTempFallback?: boolean | undefined;
  readonly maxAgeMs?: number | undefined;
};

export const pruneLintConfigCache: {
  (keepName: string, maxAgeMs?: number): (dir: string) => void;
  (dir: string, keepName: string, maxAgeMs?: number): void;
} = Function.dual(
  (args) => args.length >= 3 || (args.length === 2 && typeof args[1] === "string"),
  (dir: string, keepName: string, maxAgeMs: number = DEFAULT_CACHE_MAX_AGE_MS): void => {
    let entries: ReadonlyArray<string>;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    const cutoff = Date.now() - maxAgeMs;
    for (const name of entries) {
      if (name === keepName || !MANAGED_CACHE_FILE.test(name)) {
        continue;
      }
      const full = join(dir, name);
      try {
        const stats = statSync(full, { throwIfNoEntry: false });
        if (stats !== undefined && stats.mtimeMs <= cutoff) {
          rmSync(full, { force: true });
        }
      } catch {
        continue;
      }
    }
  },
);

function writeAtomically(dir: string, targetPath: string, body: string): boolean {
  if (existsSync(targetPath)) {
    return false;
  }
  mkdirSync(dir, { recursive: true });
  const tempPath = join(dir, `.oxlint-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tempPath, body);
    renameSync(tempPath, targetPath);
    return true;
  } catch (error) {
    rmSync(tempPath, { force: true });
    if (!existsSync(targetPath)) {
      throw error;
    }
    return false;
  }
}

export const writeLintConfigCache: {
  (
    config: OxlintConfig,
    options?: WriteLintConfigCacheOptions,
  ): (root: string) => GeneratedLintConfig;
  (root: string, config: OxlintConfig, options?: WriteLintConfigCacheOptions): GeneratedLintConfig;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (
    root: string,
    config: OxlintConfig,
    options: WriteLintConfigCacheOptions = {},
  ): GeneratedLintConfig => {
    const relocated = relocateOxlintConfig(config, root);
    const body = `${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(relocated.config))}\n`;
    const hash = String.slice(0, 16)(createHash("sha256").update(body).digest("hex"));
    const fileName = `oxlint-${hash}.json`;
    const typeAware = config.options?.typeAware !== false;

    if (options.allowTempFallback === true && !existsSync(join(root, "node_modules"))) {
      const tempDir = mkdtempSync(join(tmpdir(), "starship-lint-"));
      chmodSync(tempDir, 0o700);
      const configPath = join(tempDir, fileName);
      writeFileSync(configPath, body, { mode: 0o600 });
      return {
        root,
        configPath,
        ignoreFlags: relocated.ignoreFlags,
        typeAware,
        cleanup: () => {
          rmSync(tempDir, { recursive: true, force: true });
        },
      };
    }

    const dir = join(root, GENERATED_LINT_DIR);
    const configPath = join(dir, fileName);
    const wrote = writeAtomically(dir, configPath, body);
    if (wrote) {
      pruneLintConfigCache(dir, fileName, options.maxAgeMs);
    }
    return { root, configPath, ignoreFlags: relocated.ignoreFlags, typeAware };
  },
);
