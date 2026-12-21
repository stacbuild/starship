import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { PACKAGE_ROOT } from "./package-root.ts";

export const SKILLS_DIR = join(PACKAGE_ROOT, "skills");

export const AGENTS_SKILLS_DIR = ".agents/skills";
export const CLAUDE_SKILLS_DIR = ".claude/skills";

const INSTALLED_SKILLS_DIR = "node_modules/@stacbuild/starship/skills";

export type StarshipSkill = {
  readonly name: string;
  readonly dir: string;
};

export function starshipSkills(): ReadonlyArray<StarshipSkill> {
  if (!existsSync(SKILLS_DIR)) {
    return [];
  }
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(SKILLS_DIR, entry.name, "SKILL.md")))
    .map((entry) => ({ name: entry.name, dir: join(SKILLS_DIR, entry.name) }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

type Existing = "missing" | "same" | "link" | "file" | "directory";

function existing(path: string, baseDir: string, target: string): Existing {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined) {
    return "missing";
  }
  if (stats.isSymbolicLink()) {
    return resolve(baseDir, readlinkSync(path)) === resolve(baseDir, target) ? "same" : "link";
  }
  return stats.isDirectory() ? "directory" : "file";
}

function sameRealDirectory(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function symlinkPointsTo(linkPath: string, targetPath: string): boolean {
  const stat = lstatSync(linkPath, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink() !== true) {
    return false;
  }
  return resolve(dirname(linkPath), readlinkSync(linkPath)) === resolve(targetPath);
}

export function skillDirsAreShared(root: string): boolean {
  const agents = join(root, AGENTS_SKILLS_DIR);
  const claude = join(root, CLAUDE_SKILLS_DIR);
  return (
    sameRealDirectory(agents, claude) ||
    symlinkPointsTo(claude, agents) ||
    symlinkPointsTo(agents, claude)
  );
}

function ensureDirectory(dir: string): void {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink() === true) {
    if (!existsSync(dir)) {
      mkdirSync(resolve(dirname(dir), readlinkSync(dir)), { recursive: true });
    }
    return;
  }
  mkdirSync(dir, { recursive: true });
}

function stableSkillDestination(root: string, skill: StarshipSkill): string {
  const realRoot = realpathSync(root);
  const installed = join(realRoot, INSTALLED_SKILLS_DIR, skill.name);
  if (existsSync(join(installed, "SKILL.md"))) {
    return installed;
  }
  return realpathSync(skill.dir);
}

function link(root: string, path: string, destination: string, force: boolean): string {
  const rel = relative(root, path).replaceAll("\\", "/");
  ensureDirectory(dirname(path));
  const baseDir = realpathSync(dirname(path));
  const target = relative(baseDir, destination);
  if (resolve(baseDir, target) === resolve(baseDir, basename(path))) {
    return `- skipped ${rel} (already linked)`;
  }
  const found = existing(path, baseDir, target);
  if (found === "same") {
    return `- skipped ${rel} (already linked)`;
  }
  if (found === "directory") {
    return `- skipped ${rel} (a directory; remove it to link the Starship skill)`;
  }
  if (found !== "missing" && !force) {
    return `- skipped ${rel} (already exists; pass --force to relink)`;
  }
  if (found !== "missing") {
    unlinkSync(path);
  }
  symlinkSync(target, path, "dir");
  return `✓ ${found === "missing" ? "linked" : "relinked"} ${rel} -> ${target}`;
}

export function linkStarshipSkills(root: string, force: boolean): ReadonlyArray<string> {
  ensureDirectory(join(root, AGENTS_SKILLS_DIR));
  const shared = skillDirsAreShared(root);
  return starshipSkills().flatMap((skill) => {
    const agentsLink = join(root, AGENTS_SKILLS_DIR, skill.name);
    const destination = stableSkillDestination(root, skill);
    const agentsLine = link(root, agentsLink, destination, force);
    if (shared) {
      return [agentsLine];
    }
    const claudeLink = join(root, CLAUDE_SKILLS_DIR, skill.name);
    const agentsDir = realpathSync(dirname(agentsLink));
    return [agentsLine, link(root, claudeLink, join(agentsDir, skill.name), force)];
  });
}
