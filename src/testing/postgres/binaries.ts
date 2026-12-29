import { Array, Function, String } from "effect";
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
  String.includes(`(PostgreSQL) ${major}.`)(version);

export function findPostgres(major = DEFAULT_POSTGRES_MAJOR): string {
  const candidates = [
    `/usr/lib/postgresql/${major}/bin`,
    `/usr/pgsql-${major}/bin`,
    `/opt/homebrew/opt/postgresql@${major}/bin`,
    `/usr/local/opt/postgresql@${major}/bin`,
    `/Applications/Postgres.app/Contents/Versions/${major}/bin`,
    ...String.split(process.env.PATH ?? "", delimiter),
  ];
  for (const dir of new Set(Array.filter(candidates, Boolean))) {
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

export const serverVersion: {
  (major?: number): (bin: string) => string;
  (bin: string, major?: number): string;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (bin: string, major: number = DEFAULT_POSTGRES_MAJOR): string => {
    const postgres = join(bin, "postgres");
    const result = spawnSync(postgres, ["--version"], { encoding: "utf8" });
    const version = String.trim(result.stdout ?? "");
    if (result.status !== 0) {
      throw new Error(
        `${postgres} --version failed: ${String.trim(result.stderr ?? "") || result.error?.message}`,
      );
    }
    if (!isMajor(version, major)) {
      throw new Error(`${postgres} is "${version}", not PostgreSQL ${major}`);
    }
    return version;
  },
);

export const runTool: {
  (name: string, args: Array<string>): (bin: string) => ToolOutput;
  (bin: string, name: string, args: Array<string>): ToolOutput;
} = Function.dual(3, (bin: string, name: string, args: Array<string>): ToolOutput => {
  const result = spawnSync(join(bin, name), args, {
    env: toolEnv(),
    encoding: "utf8",
    timeout: 120_000,
  });
  const output = String.trim(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  return { ok: result.status === 0, output: Array.join(String.split(output, "\n").slice(-3), " ") };
});

export const isAccepting: {
  (folder: string): (bin: string) => boolean;
  (bin: string, folder: string): boolean;
} = Function.dual(
  2,
  (bin: string, folder: string): boolean =>
    spawnSync(join(bin, "pg_isready"), ["-q", "-h", folder, "-p", "5432", "-t", "5"]).status === 0,
);
