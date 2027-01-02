import { Array, Order, Record, Result, Schema, String } from "effect";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PRESETS = join(import.meta.dirname, "../../tsconfig");

const EFFECT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

const TSGO = join(
  dirname(fileURLToPath(import.meta.resolve("@effect/tsgo/package.json"))),
  "dist/effect-tsgo.cjs",
);

const DIAGNOSTIC = /^(?<file>\S+)\(\d+,\d+\): .* effect\((?<rule>\w+)\)$/;

export const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

export function makeEffectRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-effect-tsgo-"));
  const manifest = json({ name: "probe", type: "module" });
  for (const [rel, content] of Record.toEntries({ "package.json": manifest, ...files })) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(EFFECT, join(dir, "node_modules/effect"), "dir");
  return dir;
}

export async function effectDiagnostics(dir: string): Promise<ReadonlyArray<string>> {
  const child = Bun.spawn(
    [process.execPath, TSGO, "tsrs", "--noEmit", "--pretty", "false", "-p", "tsconfig.json"],
    { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const lines = Array.filter(
    String.split(`${stdout}${stderr}`, "\n"),
    (line) => line !== "" && !String.startsWith(" ")(line),
  );
  const found = Array.map(lines, (line) => {
    const groups = DIAGNOSTIC.exec(line)?.groups;
    return groups === undefined ? line : `${groups.file} ${groups.rule}`;
  });
  return Array.sort(Array.dedupe(found), Order.String);
}
