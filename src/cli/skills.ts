import { Array, Function, Option, Order, String } from "effect";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { PACKAGE_ROOT } from "./package-root.ts";

const SKILLS_DIR = join(PACKAGE_ROOT, "skills");

const AGENTS_SKILLS_DIR = ".agents/skills";
const CLAUDE_SKILLS_DIR = ".claude/skills";
const CODEX_SKILLS_DIR = ".codex/skills";

const SKILL_FILE = "SKILL.md";

const OS_FILES: ReadonlySet<string> = new Set([".DS_Store", "Thumbs.db"]);

type StarshipSkill = {
  readonly name: string;
  readonly dir: string;
};

type SkillFiles = ReadonlyMap<string, string>;

type SkillEntry =
  | { readonly state: "missing" | "current" | "package-link" | "foreign" }
  | { readonly state: "other-link"; readonly target: string }
  | { readonly state: "stale"; readonly difference: string };

type SkillProblem = {
  readonly file: string;
  readonly detail: string;
};

export function starshipSkills(): ReadonlyArray<StarshipSkill> {
  if (!existsSync(SKILLS_DIR)) {
    return [];
  }
  const entries = Array.filter(
    readdirSync(SKILLS_DIR, { withFileTypes: true }),
    (entry) => entry.isDirectory() && existsSync(join(SKILLS_DIR, entry.name, SKILL_FILE)),
  );
  const skills = Array.map(entries, (entry): StarshipSkill => ({
    name: entry.name,
    dir: join(SKILLS_DIR, entry.name),
  }));
  return Array.sort(
    skills,
    Order.make<StarshipSkill>((a, b) => String.localeCompare(b.name)(a.name)),
  );
}

function posix(path: string): string {
  return String.replaceAll("\\", "/")(path);
}

function sameRealDirectory(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function isSymlink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

function linkTarget(path: string): string {
  return resolve(realpathSync(dirname(path)), readlinkSync(path));
}

function symlinkPointsTo(linkPath: string, targetPath: string): boolean {
  return (
    isSymlink(linkPath) &&
    (linkTarget(linkPath) === resolve(targetPath) || sameRealDirectory(linkPath, targetPath))
  );
}

function skillDirsAreShared(root: string): boolean {
  const agents = join(root, AGENTS_SKILLS_DIR);
  const claude = join(root, CLAUDE_SKILLS_DIR);
  return (
    sameRealDirectory(agents, claude) ||
    symlinkPointsTo(claude, agents) ||
    symlinkPointsTo(agents, claude)
  );
}

function ensureDirectory(dir: string): void {
  if (!isSymlink(dir)) {
    mkdirSync(dir, { recursive: true });
  } else if (!existsSync(dir)) {
    mkdirSync(linkTarget(dir), { recursive: true });
  }
}

function skillFiles(dir: string): SkillFiles {
  return new Map(
    Array.sort(
      Array.map(
        Array.filter(
          readdirSync(dir, { recursive: true, withFileTypes: true }),
          (entry) => !entry.isDirectory() && !OS_FILES.has(entry.name),
        ),
        (entry): readonly [string, string] => {
          const full = join(entry.parentPath, entry.name);
          return [
            posix(relative(dir, full)),
            entry.isFile() ? readFileSync(full, "utf8") : `symlink ${readlinkSync(full)}`,
          ];
        },
      ),
      Order.make<readonly [string, string]>(([a], [b]) => String.localeCompare(b)(a)),
    ),
  );
}

function sameText(a: string | undefined, b: string): boolean {
  return (
    a !== undefined && String.replaceAll("\r\n", "\n")(a) === String.replaceAll("\r\n", "\n")(b)
  );
}

function firstDifference(copy: SkillFiles, shipped: SkillFiles): string | undefined {
  const changed = Option.getOrUndefined(
    Array.findFirst([...shipped], ([file, content]) => !sameText(copy.get(file), content)),
  );
  if (changed !== undefined) {
    return copy.has(changed[0]) ? `${changed[0]} differs` : `${changed[0]} is missing`;
  }
  const extra = Option.getOrUndefined(
    Array.findFirst([...copy.keys()], (file) => !shipped.has(file)),
  );
  return extra === undefined ? undefined : `${extra} is not a file of the installed skill`;
}

function isInstalledPath(path: string): boolean {
  return String.includes("/node_modules/")(posix(path));
}

function classifyLink(root: string, path: string, skill: StarshipSkill): SkillEntry {
  const target = linkTarget(path);
  const real = existsSync(path) ? realpathSync(path) : undefined;
  if (
    isInstalledPath(target) ||
    (real !== undefined && (isInstalledPath(real) || real === realpathSync(skill.dir)))
  ) {
    return { state: "package-link" };
  }
  const inRepo =
    real !== undefined && !String.startsWith("..")(posix(relative(realpathSync(root), real)));
  return inRepo &&
    lstatSync(real).isDirectory() &&
    firstDifference(skillFiles(real), skillFiles(skill.dir)) === undefined
    ? { state: "current" }
    : { state: "other-link", target: posix(readlinkSync(path)) };
}

function classify(root: string, path: string, skill: StarshipSkill): SkillEntry {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    return { state: "missing" };
  }
  if (stat.isSymbolicLink()) {
    return classifyLink(root, path, skill);
  }
  if (!stat.isDirectory()) {
    return { state: "foreign" };
  }
  const copy = skillFiles(path);
  const difference = firstDifference(copy, skillFiles(skill.dir));
  if (difference === undefined) {
    return { state: "current" };
  }
  return copy.size === 0 || /starship/i.test(copy.get(SKILL_FILE) ?? "")
    ? { state: "stale", difference }
    : { state: "foreign" };
}

function writeCopy(path: string, skill: StarshipSkill): void {
  rmSync(path, { recursive: true, force: true });
  for (const [file, content] of skillFiles(skill.dir)) {
    const destination = join(path, file);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
}

type Placement = {
  readonly root: string;
  readonly rel: string;
  readonly skill: StarshipSkill;
  readonly force: boolean;
  readonly linkTo?: string;
};

function place({ root, rel, skill, force, linkTo }: Placement): string {
  const path = join(root, rel);
  const entry = classify(root, path, skill);
  if (entry.state === "current") {
    return `- skipped ${rel} (matches the installed skill)`;
  }
  if (entry.state === "foreign") {
    return `- skipped ${rel} (not a Starship skill; rename or remove it to get the Starship one)`;
  }
  if (entry.state === "other-link" && !force) {
    return `- skipped ${rel} (a symlink to ${entry.target}; pass --force to replace it)`;
  }
  if (linkTo === undefined || entry.state === "stale") {
    writeCopy(path, skill);
    return {
      missing: `✓ copied ${rel}`,
      stale: `✓ updated ${rel}`,
      "package-link": `✓ replaced the symlink ${rel} with a copy`,
      "other-link": `✓ replaced the symlink ${rel} with a copy`,
    }[entry.state];
  }
  rmSync(path, { force: true });
  symlinkSync(linkTo, path, "dir");
  return `✓ linked ${rel} -> ${linkTo}`;
}

function linksToAgents(root: string, name: string): boolean {
  return symlinkPointsTo(
    join(root, CLAUDE_SKILLS_DIR, name),
    join(realpathSync(join(root, AGENTS_SKILLS_DIR)), name),
  );
}

export const syncStarshipSkills: {
  (force: boolean): (root: string) => ReadonlyArray<string>;
  (root: string, force: boolean): ReadonlyArray<string>;
} = Function.dual(2, (root: string, force: boolean): ReadonlyArray<string> => {
  ensureDirectory(join(root, AGENTS_SKILLS_DIR));
  const shared = skillDirsAreShared(root);
  if (!shared) {
    ensureDirectory(join(root, CLAUDE_SKILLS_DIR));
  }
  return Array.flatMap(starshipSkills(), (skill) => {
    const copied = place({ root, rel: `${AGENTS_SKILLS_DIR}/${skill.name}`, skill, force });
    if (shared) {
      return [copied];
    }
    const rel = `${CLAUDE_SKILLS_DIR}/${skill.name}`;
    if (linksToAgents(root, skill.name)) {
      return [copied, `- skipped ${rel} (already linked)`];
    }
    const linkTo = posix(
      relative(
        realpathSync(join(root, CLAUDE_SKILLS_DIR)),
        join(realpathSync(join(root, AGENTS_SKILLS_DIR)), skill.name),
      ),
    );
    return [copied, place({ root, rel, skill, force, linkTo })];
  });
});

export function skillDirectories(root: string): ReadonlyArray<string> {
  const realRoot = realpathSync(root);
  const dirs = Array.flatMap([AGENTS_SKILLS_DIR, CLAUDE_SKILLS_DIR, CODEX_SKILLS_DIR], (dir) =>
    existsSync(join(root, dir))
      ? [dir, posix(relative(realRoot, realpathSync(join(root, dir))))]
      : [],
  );
  return Array.filter([...new Set(dirs)], (dir) => dir !== "" && !String.startsWith("..")(dir));
}

function entryDetail(rel: string, entry: SkillEntry): string | undefined {
  switch (entry.state) {
    case "current":
      return undefined;
    case "missing":
      return `missing Starship skill ${rel}`;
    case "package-link":
      return `${rel} is a symlink into the installed package, so it is broken in a checkout without node_modules`;
    case "other-link":
      return `${rel} is a symlink to ${entry.target}, not a copy of the installed Starship skill`;
    case "stale":
      return `${rel} differs from the installed @stacbuild/starship: ${entry.difference}`;
    case "foreign":
      return `${rel} is not the Starship skill of that name; rename or remove it, then run \`bunx starship init\``;
  }
}

function retiredLinks(root: string, base: string): ReadonlyArray<SkillProblem> {
  const dir = join(root, base);
  const shipped = new Set(Array.map(starshipSkills(), ({ name }) => name));
  return existsSync(dir)
    ? Array.map(
        Array.filter(
          Array.map(
            Array.filter(
              Array.filter(
                readdirSync(dir),
                (name) => !shipped.has(name) && isSymlink(join(dir, name)),
              ),
              (name) => !existsSync(join(dir, name)),
            ),
            (name) => ({ name, target: posix(readlinkSync(join(dir, name))) }),
          ),
          ({ target }) => String.includes("/starship/skills/")(target),
        ),
        ({ name, target }) => ({
          file: `${base}/${name}`,
          detail: `broken Starship skill symlink ${base}/${name} -> ${target}; remove it`,
        }),
      )
    : [];
}

export function skillProblems(root: string): ReadonlyArray<SkillProblem> {
  const bases = skillDirsAreShared(root)
    ? [AGENTS_SKILLS_DIR]
    : [AGENTS_SKILLS_DIR, CLAUDE_SKILLS_DIR];
  const problems = Array.flatMap(starshipSkills(), (skill) =>
    Array.flatMap(bases, (base) => {
      if (
        base === CLAUDE_SKILLS_DIR &&
        existsSync(join(root, AGENTS_SKILLS_DIR)) &&
        linksToAgents(root, skill.name)
      ) {
        return [];
      }
      const file = `${base}/${skill.name}`;
      const detail = entryDetail(file, classify(root, join(root, file), skill));
      return detail === undefined ? [] : [{ file, detail }];
    }),
  );
  return [...problems, ...Array.flatMap(bases, (base) => retiredLinks(root, base))];
}
