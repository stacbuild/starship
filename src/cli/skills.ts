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
import { dirname, join, relative, resolve } from "node:path";
import { PACKAGE_ROOT } from "./package-root.ts";

export const SKILLS_DIR = join(PACKAGE_ROOT, "skills");

export const AGENTS_SKILLS_DIR = ".agents/skills";
export const CLAUDE_SKILLS_DIR = ".claude/skills";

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

function existing(path: string, target: string): Existing {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined) {
    return "missing";
  }
  if (stats.isSymbolicLink()) {
    return resolve(dirname(path), readlinkSync(path)) === resolve(dirname(path), target)
      ? "same"
      : "link";
  }
  return stats.isDirectory() ? "directory" : "file";
}

function link(root: string, path: string, destination: string, force: boolean): string {
  const rel = relative(root, path).replaceAll("\\", "/");
  mkdirSync(dirname(path), { recursive: true });
  const target = relative(realpathSync(dirname(path)), destination);
  const found = existing(path, target);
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
  return starshipSkills().flatMap((skill) => {
    const agentsLink = join(root, AGENTS_SKILLS_DIR, skill.name);
    const claudeLink = join(root, CLAUDE_SKILLS_DIR, skill.name);
    const agentsLine = link(root, agentsLink, realpathSync(skill.dir), force);
    const agentsDir = realpathSync(dirname(agentsLink));
    return [agentsLine, link(root, claudeLink, join(agentsDir, skill.name), force)];
  });
}
