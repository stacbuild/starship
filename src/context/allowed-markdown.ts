import { Array, Function, Option, Order, String } from "effect";
import { existsSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { isOracleFile, matchGlobWithin } from "../core/index.ts";
import { GENERATED_SEGMENTS, listFiles } from "./files.ts";

export type MarkdownWaiver = {
  readonly path: string;
  readonly sunset: string;
};

type StrayMarkdown = {
  readonly file: string;
  readonly sunset: string | undefined;
};

type MarkdownSurfaces = {
  readonly glossaries: ReadonlyArray<string>;
  readonly workspaceDirs: ReadonlyArray<string>;
  readonly allow: ReadonlyArray<string>;
  readonly waivers: ReadonlyArray<MarkdownWaiver>;
  readonly files: ReadonlyArray<string> | undefined;
};

const MARKDOWN_FILE = /\.md$/i;

const ROOT_MARKDOWN: ReadonlyArray<string> = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTEXT-MAP.md",
  "GLOSSARY.md",
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CHANGELOG.md",
];

const SKILL_DIRS: ReadonlyArray<string> = [".agents/skills", ".claude/skills", ".codex/skills"];

const MARKDOWN_DIRS: ReadonlyArray<string> = [
  "docs",
  ".github",
  "skills",
  "templates",
  ...SKILL_DIRS,
];

const SKIPPED_SEGMENTS: ReadonlySet<string> = new Set([...GENERATED_SEGMENTS, ".starship"]);

const SKIPPED_DIRS: ReadonlyArray<string> = ["build", "actions/oracle-cache/bundle"];

function within(dirs: ReadonlyArray<string>, file: string): boolean {
  return Array.some(dirs, (dir) => String.startsWith(`${dir}/`)(file));
}

function isGenerated(file: string): boolean {
  return (
    Array.some(String.split(file, "/"), (segment) => SKIPPED_SEGMENTS.has(segment)) ||
    within(SKIPPED_DIRS, `${file}/`)
  );
}

function linkedSkillDirs(root: string): ReadonlyArray<string> {
  return Array.flatMap(SKILL_DIRS, (dir) => {
    const full = join(root, dir);
    if (!existsSync(full)) {
      return [];
    }
    const target = String.replaceAll("\\", "/")(relative(realpathSync(root), realpathSync(full)));
    return target === "" || String.startsWith("..")(target) ? [] : [target];
  });
}

const holds = (dir: string, file: string): boolean =>
  dir === "." || String.startsWith(`${dir}/`)(file);

function oracleGlossaries(
  root: string,
  files: ReadonlyArray<string>,
  workspaceDirs: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const deepestFirst = Array.sort(
    workspaceDirs,
    Order.flip(Order.mapInput(Order.Number, (dir: string) => (dir === "." ? 0 : dir.length))),
  );
  const oracles = Array.filter(files, (file) => isOracleFile(basename(file)));
  return Array.flatMap(oracles, (file) => {
    const dir = Option.getOrUndefined(Array.findFirst(deepestFirst, (each) => holds(each, file)));
    return dir === undefined || !existsSync(join(root, file)) ? [] : [`${dir}/GLOSSARY.md`];
  });
}

export const strayMarkdown: {
  (surfaces: MarkdownSurfaces): (root: string) => ReadonlyArray<StrayMarkdown>;
  (root: string, surfaces: MarkdownSurfaces): ReadonlyArray<StrayMarkdown>;
} = Function.dual(
  2,
  (
    root: string,
    { glossaries, workspaceDirs, allow, waivers, files }: MarkdownSurfaces,
  ): ReadonlyArray<StrayMarkdown> => {
    const listed = listFiles(root, { files, excluded: isGenerated });
    const allowedFiles = new Set([
      ...ROOT_MARKDOWN,
      ...glossaries,
      ...oracleGlossaries(root, listed, workspaceDirs),
    ]);
    const allowedDirs = [...MARKDOWN_DIRS, ...linkedSkillDirs(root)];
    const stray = Array.filter(
      listed,
      (file) =>
        MARKDOWN_FILE.test(file) &&
        !allowedFiles.has(file) &&
        !within(allowedDirs, file) &&
        !Array.some(allow, (pattern) => matchGlobWithin(pattern, file)) &&
        existsSync(join(root, file)),
    );
    return Array.map(stray, (file) => ({
      file,
      sunset: Option.getOrUndefined(
        Array.findFirst(waivers, (waiver) => matchGlobWithin(waiver.path, file)),
      )?.sunset,
    }));
  },
);
