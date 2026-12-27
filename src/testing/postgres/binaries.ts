import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DEFAULT_POSTGRES_MAJOR } from "../args.ts";

type ToolOutput = {
  readonly ok: boolean;
  readonly output: string;
};

export const toolEnv = () => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  LC_ALL: "C",
  LANG: "C",
});

const isMajor = (version: string, major: number): boolean =>
  version.includes(`(PostgreSQL) ${major}.`);

export function findPostgres(major = DEFAULT_POSTGRES_MAJOR): string {
  const candidates = [
    `/usr/lib/postgresql/${major}/bin`,
    `/usr/pgsql-${major}/bin`,
    `/opt/homebrew/opt/postgresql@${major}/bin`,
    `/usr/local/opt/postgresql@${major}/bin`,
    `/Applications/Postgres.app/Contents/Versions/${major}/bin`,
    ...(process.env.PATH ?? "").split(delimiter),
  ];
  for (const dir of new Set(candidates.filter(Boolean))) {
    if (!existsSync(join(dir, "initdb")) || !existsSync(join(dir, "pg_ctl"))) {
      continue;
    }
    const version = spawnSync(join(dir, "initdb"), ["--version"], { encoding: "utf8" }).stdout;
    if (isMajor(version ?? "", major)) {
      return dir;
    }
  }
  throw new Error(
    `The tests need PostgreSQL ${major}, and none was found. ` +
      `On macOS: brew install postgresql@${major}. On Debian or Ubuntu: postgresql-${major} from apt.postgresql.org.`,
  );
}

export function serverVersion(bin: string, major = DEFAULT_POSTGRES_MAJOR): string {
  const postgres = join(bin, "postgres");
  const result = spawnSync(postgres, ["--version"], { encoding: "utf8" });
  const version = (result.stdout ?? "").trim();
  if (result.status !== 0) {
    throw new Error(
      `${postgres} --version failed: ${(result.stderr ?? "").trim() || result.error?.message}`,
    );
  }
  if (!isMajor(version, major)) {
    throw new Error(`${postgres} is "${version}", not PostgreSQL ${major}`);
  }
  return version;
}

export function runTool(bin: string, name: string, args: Array<string>): ToolOutput {
  const result = spawnSync(join(bin, name), args, {
    env: toolEnv(),
    encoding: "utf8",
    timeout: 120_000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { ok: result.status === 0, output: output.split("\n").slice(-3).join(" ") };
}

export const isAccepting = (bin: string, folder: string): boolean =>
  spawnSync(join(bin, "pg_isready"), ["-q", "-h", folder, "-p", "5432", "-t", "5"]).status === 0;
