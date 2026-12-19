import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";

export type ProseRuleId =
  | "no-em-dash"
  | "chat-residue"
  | "placeholder-residue"
  | "negative-parallelism"
  | "copula-inflation"
  | "trailing-analysis"
  | "throat-clearing"
  | "ai-hype-vocab";

export type ProseFinding = {
  readonly level: "fail";
  readonly rule: ProseRuleId;
  readonly file: string;
  readonly line: number;
  readonly detail: string;
  readonly fix: string;
};

export type ProseReport = {
  readonly scannedFiles: number;
  readonly markdownFiles: number;
  readonly findings: ReadonlyArray<ProseFinding>;
};

export type CheckProseOptions = {
  readonly ignoreDirs?: ReadonlyArray<string>;
};

type MarkdownProseRule = {
  readonly id: Exclude<ProseRuleId, "no-em-dash">;
  readonly pattern: RegExp;
  readonly detail: string;
  readonly fix: string;
};

type ProseBlock = {
  readonly startLine: number;
  readonly text: string;
};

const EM_DASH = "\u2014";

const ALL_TEXT_EXTENSIONS = new Set([
  ".md",
  ".mdx",
  ".yaml",
  ".yml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".json",
  ".txt",
]);

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx"]);

const DEFAULT_IGNORED_SEGMENTS = new Set([
  ".git",
  ".entire",
  "node_modules",
  ".turbo",
  ".output",
  ".wrangler",
  ".next",
]);

const DEFAULT_IGNORED_PREFIXES: ReadonlyArray<string> = [
  ".agents/skills",
  ".claude/skills",
  "dist",
  "build",
  "coverage",
];

const MARKDOWN_RULES: ReadonlyArray<MarkdownProseRule> = [
  {
    id: "chat-residue",
    pattern:
      /^(?:Certainly|Absolutely|Of course|Great question)!|\b(?:I hope this helps|Let me know if you (?:need|have|want)|As an AI|knowledge cutoff|utm_source=chatgpt)\b/i,
    detail: "chatbot wrapper or assistant residue in committed docs",
    fix: "Delete the conversational filler and keep only technical facts.",
  },
  {
    id: "placeholder-residue",
    pattern: /\[(?:Insert|TODO)\b|\bLorem ipsum\b/i,
    detail: "unfinished placeholder text",
    fix: "Replace the placeholder with real content or remove it.",
  },
  {
    id: "negative-parallelism",
    pattern:
      /\bnot just\b[^.!?]{1,80}\bbut\b|\bnot only\b[^.!?]{1,80}\bbut also\b|\bit(?:'s| is) not\b[^.!?]{1,60},\s*it(?:'s| is)\b/i,
    detail: "negative-parallelism rhetoric",
    fix: "State the direct positive fact once instead of staging a contrast.",
  },
  {
    id: "copula-inflation",
    pattern:
      /\b(?:serves|serve|stands|stand) as\b|\bis a testament\b|\bplays a (?:crucial|vital|key|pivotal) role\b|\bmarks a (?:pivotal|significant)\b/i,
    detail: "inflated copula phrase",
    fix: "Use a plain verb such as `is`, `has`, `runs`, or `acts`.",
  },
  {
    id: "trailing-analysis",
    pattern:
      /,\s+(?:highlighting|underscoring|showcasing|reflecting|symbolizing|fostering|ensuring|emphasizing|contributing to)\b/i,
    detail: "trailing -ing commentary clause",
    fix: "Drop the commentary tail or split into a concrete second sentence.",
  },
  {
    id: "throat-clearing",
    pattern:
      /(?:^|[.!?]\s+)(?:Additionally|Moreover|Furthermore|In conclusion|Overall|Ultimately|At its core|In today's|Let's dive in|Here's the thing|Let me be clear)\b/i,
    detail: "throat-clearing opener",
    fix: "Delete the transition phrase and lead with the concrete point.",
  },
  {
    id: "ai-hype-vocab",
    pattern:
      /\b(?:delve|delves|delving|tapestry|transformative|game-changer|cutting-edge|supercharge|embark|multifaceted|meticulous|paramount|holistic|seamless|seamlessly)\b/i,
    detail: "generic hype vocabulary",
    fix: "Replace with plain concrete words naming what the code actually does.",
  },
];

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function isIgnored(relPath: string, ignoredPrefixes: ReadonlyArray<string>): boolean {
  const normalized = normalizePath(relPath);
  for (const segment of normalized.split("/")) {
    if (DEFAULT_IGNORED_SEGMENTS.has(segment)) {
      return true;
    }
  }
  for (const prefix of ignoredPrefixes) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

function collectFiles(root: string, ignoredPrefixes: ReadonlyArray<string>): ReadonlyArray<string> {
  if (existsSync(join(root, ".git"))) {
    const git = Bun.spawnSync(
      ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, stdout: "pipe", stderr: "ignore" },
    );
    if (git.exitCode === 0) {
      const files: Array<string> = [];
      for (const rel of git.stdout.toString("utf8").split("\0")) {
        if (rel.length === 0) {
          continue;
        }
        const normalized = normalizePath(rel);
        if (
          isIgnored(normalized, ignoredPrefixes) ||
          !ALL_TEXT_EXTENSIONS.has(extname(normalized).toLowerCase())
        ) {
          continue;
        }
        const full = join(root, normalized);
        if (existsSync(full)) {
          files.push(full);
        }
      }
      return files.sort();
    }
  }

  const out: Array<string> = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(dir, entry.name);
      const rel = normalizePath(relative(root, full));
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_SEGMENTS.has(entry.name) || isIgnored(rel, ignoredPrefixes)) {
          continue;
        }
        walk(full);
      } else if (entry.isFile() && ALL_TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
        if (!isIgnored(rel, ignoredPrefixes)) {
          out.push(full);
        }
      }
    }
  };
  walk(root);
  return out.sort();
}

function stripInlineCodeSpans(text: string): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      let ticks = 0;
      while (i + ticks < text.length && text[i + ticks] === "`") {
        ticks++;
      }
      const closeIndex = text.indexOf("`".repeat(ticks), i + ticks);
      if (closeIndex !== -1) {
        result += " ";
        i = closeIndex + ticks;
        continue;
      }
    }
    result += text[i] ?? "";
    i++;
  }
  return result;
}

function scrubInlineProse(text: string): string {
  return stripInlineCodeSpans(text)
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/https?:\/\/\S+/g, " ")
    .replaceAll(/"[^"]*"/g, " ")
    .replaceAll(/\u201c[^\u201d]*\u201d/g, " ")
    .replaceAll(/(^|[\s(])'[^']+'(?=$|[\s).,;:!?])/g, "$1 ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function findFrontmatterEnd(lines: ReadonlyArray<string>): number {
  if (lines[0]?.trim() !== "---") {
    return -1;
  }
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      return i;
    }
  }
  return -1;
}

function extractProseBlocks(lines: ReadonlyArray<string>): ReadonlyArray<ProseBlock> {
  const blocks: Array<ProseBlock> = [];
  const startIndex = findFrontmatterEnd(lines) + 1;
  let fenceChar: string | undefined;
  let fenceLen = 0;
  let currentLines: Array<string> = [];
  let currentStart = 0;

  const flush = (): void => {
    if (currentLines.length === 0) {
      return;
    }
    const prose = scrubInlineProse(currentLines.join(" "));
    if (prose.length > 0) {
      blocks.push({ startLine: currentStart, text: prose });
    }
    currentLines = [];
  };

  for (let i = startIndex; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (fenceChar === undefined) {
      const open = trimmed.match(/^(`{3,}|~{3,})/);
      if (open !== null && open[1] !== undefined) {
        flush();
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
    } else {
      const closePattern = fenceChar === "`" ? /^`+\s*$/ : /^~+\s*$/;
      if (closePattern.test(trimmed) && trimmed.length >= fenceLen) {
        fenceChar = undefined;
        fenceLen = 0;
      }
      continue;
    }

    if (trimmed.length === 0 || /^[-*_]{3,}$/.test(trimmed)) {
      flush();
      continue;
    }

    if (trimmed.startsWith("|")) {
      flush();
      if (/^\|[\s:|-]+\|?$/.test(trimmed)) {
        continue;
      }
      const cells = trimmed
        .replaceAll(/^\||\|$/g, "")
        .split("|")
        .map((cell) => scrubInlineProse(cell))
        .filter((cell) => cell.length > 0);
      for (const cell of cells) {
        blocks.push({ startLine: i + 1, text: cell });
      }
      continue;
    }

    const isBlockStart = /^(?:#{1,6}\s+|(?:[-*+]|\d+\.)\s+|>\s*)/.test(trimmed);
    const cleaned = trimmed
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*+]|\d+\.)\s+/, "")
      .replace(/^>\s*/, "");

    if (isBlockStart || currentLines.length === 0) {
      flush();
      currentStart = i + 1;
    }
    currentLines.push(cleaned);
  }

  flush();
  return blocks;
}

function checkMarkdownLines(
  relPath: string,
  lines: ReadonlyArray<string>,
  findings: Array<ProseFinding>,
): void {
  for (const block of extractProseBlocks(lines)) {
    for (const rule of MARKDOWN_RULES) {
      const match = block.text.match(rule.pattern);
      if (match !== null) {
        findings.push({
          level: "fail",
          rule: rule.id,
          file: relPath,
          line: block.startLine,
          detail: `${rule.detail} ("${match[0].trim()}")`,
          fix: rule.fix,
        });
      }
    }
  }
}

export function checkProse(root: string, options: CheckProseOptions = {}): ProseReport {
  const ignoredPrefixes = options.ignoreDirs ?? DEFAULT_IGNORED_PREFIXES;
  const files = collectFiles(root, ignoredPrefixes);

  const findings: Array<ProseFinding> = [];
  let markdownFiles = 0;

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const rel = normalizePath(relative(root, file));
    const lines = content.split("\n");

    if (content.includes(EM_DASH)) {
      for (let index = 0; index < lines.length; index++) {
        const text = lines[index];
        if (text !== undefined && text.includes(EM_DASH)) {
          findings.push({
            level: "fail",
            rule: "no-em-dash",
            file: rel,
            line: index + 1,
            detail: "em-dash character is banned",
            fix: "Rewrite using a colon, period, comma, or parentheses.",
          });
        }
      }
    }

    if (MARKDOWN_EXTENSIONS.has(extname(file).toLowerCase())) {
      markdownFiles++;
      checkMarkdownLines(rel, lines, findings);
    }
  }

  return { scannedFiles: files.length, markdownFiles, findings };
}
