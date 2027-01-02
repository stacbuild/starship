import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Option, Schema, String } from "effect";
import { skillDirectories } from "./skills.ts";

const IGNORE_FILE = ".prettierignore";

const HEADER =
  "# Agent skills are copies of files from other packages, so `bun fmt` leaves them as they are.";

const SKILL_PATHS: ReadonlyArray<string> = ["writing/SKILL.md", "writing/references/a.md"];

const Bunfig = Schema.Struct({
  fmt: Schema.Struct({ ignorePatterns: Schema.Array(Schema.String) }),
});

const decodeBunfig = Schema.decodeUnknownOption(Bunfig);

function bunfigPatterns(root: string): ReadonlyArray<string> {
  try {
    const parsed: unknown = Bun.TOML.parse(readFileSync(join(root, "bunfig.toml"), "utf8"));
    return Option.match(decodeBunfig(parsed), {
      onNone: () => [],
      onSome: ({ fmt }) => fmt.ignorePatterns,
    });
  } catch {
    return [];
  }
}

export function ignoreSkillDirectories(root: string): ReadonlyArray<string> {
  const patterns = Array.map(bunfigPatterns(root), (pattern) => new Bun.Glob(pattern));
  const path = join(root, IGNORE_FILE);
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const listed = new Set(Array.map(String.split(existing, /\r?\n/), (line) => String.trim(line)));
  const missing = Array.filter(
    Array.map(
      Array.filter(skillDirectories(root), (dir) =>
        Array.some(
          SKILL_PATHS,
          (file) => !Array.some(patterns, (pattern) => pattern.match(`${dir}/${file}`)),
        ),
      ),
      (dir) => `/${dir}/`,
    ),
    (line) => !listed.has(line),
  );
  if (missing.length === 0) {
    return [];
  }
  const kept = existing === "" || String.endsWith("\n")(existing) ? existing : `${existing}\n`;
  const header = listed.has(HEADER) ? [] : [HEADER];
  writeFileSync(path, `${kept}${Array.join([...header, ...missing], "\n")}\n`);
  return [
    `✓ ${existing === "" ? "created" : "updated"} ${IGNORE_FILE} (keeps \`bun fmt\` out of ${Array.join(missing, " and ")})`,
  ];
}
