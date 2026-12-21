import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from "node:fs";
import { extname, join, relative } from "node:path";
import { matchGlobWithin } from "../core/index.ts";
import type { ProseRuleId } from "./meta.ts";
import { PROSE_RULE_META } from "./meta.ts";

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
  readonly exclude?: ReadonlyArray<string> | undefined;
  readonly files?: ReadonlyArray<string> | undefined;
};

type MarkdownProseRule = {
  readonly id: Exclude<ProseRuleId, "starship/no-em-dash">;
  readonly pattern: RegExp;
  readonly detail: string;
};

type ProseBlock = {
  readonly startLine: number;
  readonly text: string;
};

type Excluded = (relPath: string) => boolean;

const EM_DASH = "\u2014";

const BINARY_SNIFF_BYTES = 8000;

const MARKDOWN_EXTENSIONS = new Set([".md", ".mdx"]);

const DEFAULT_IGNORED_SEGMENTS = new Set([
  ".git",
  ".entire",
  "node_modules",
  ".turbo",
  ".output",
  ".wrangler",
  ".next",
  "dist",
  "coverage",
]);

const DEFAULT_IGNORED_PREFIXES: ReadonlyArray<string> = [
  "build",
  ".agents/skills",
  ".claude/skills",
];

const DEFAULT_IGNORED_FILES = new Set([
  "bun.lock",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

const MARKDOWN_RULES: ReadonlyArray<MarkdownProseRule> = [
  {
    id: "starship/chat-residue",
    pattern:
      /^(?:Certainly|Absolutely|Of course|Great question)!|\b(?:I hope this helps|Let me know if you (?:need|have|want)|As an AI|knowledge cutoff|utm_source=chatgpt)\b/i,
    detail: "chatbot wrapper or assistant residue in committed docs",
  },
  {
    id: "starship/placeholder-residue",
    pattern: /\[(?:Insert|TODO)\b|\bLorem ipsum\b/i,
    detail: "unfinished placeholder text",
  },
  {
    id: "starship/negative-parallelism",
    pattern:
      /\bnot just\b[^.!?]{1,80}\bbut\b|\bnot only\b[^.!?]{1,80}\bbut also\b|\bit(?:'s| is) not\b[^.!?]{1,60},\s*it(?:'s| is)\b/i,
    detail: "negative-parallelism rhetoric",
  },
  {
    id: "starship/copula-inflation",
    pattern:
      /\b(?:serves|serve|stands|stand) as\b|\bis a testament\b|\bplays a (?:crucial|vital|key|pivotal) role\b|\bmarks a (?:pivotal|significant)\b/i,
    detail: "inflated copula phrase",
  },
  {
    id: "starship/trailing-analysis",
    pattern:
      /,\s+(?:highlighting|underscoring|showcasing|reflecting|symbolizing|fostering|ensuring|emphasizing|contributing to)\b/i,
    detail: "trailing -ing commentary clause",
  },
  {
    id: "starship/throat-clearing",
    pattern:
      /(?:^|[.!?]\s+)(?:Additionally|Moreover|Furthermore|In conclusion|Overall|Ultimately|At its core|In today's|Let's dive in|Here's the thing|Let me be clear)\b/i,
    detail: "throat-clearing opener",
  },
  {
    id: "starship/ai-hype-vocab",
    pattern:
      /\b(?:delve|delves|delving|tapestry|transformative|game-changer|cutting-edge|supercharge|embark|multifaceted|meticulous|paramount|holistic|seamless|seamlessly)\b/i,
    detail: "generic hype vocabulary",
  },
];

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function excludedBy(patterns: ReadonlyArray<string>): Excluded {
  return (relPath) => {
    const segments = relPath.split("/");
    return (
      segments.some((segment) => DEFAULT_IGNORED_SEGMENTS.has(segment)) ||
      DEFAULT_IGNORED_FILES.has(segments.at(-1) ?? "") ||
      DEFAULT_IGNORED_PREFIXES.some(
        (prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`),
      ) ||
      patterns.some((pattern) => matchGlobWithin(pattern, relPath))
    );
  };
}

function gitFiles(root: string): ReadonlyArray<string> | undefined {
  if (!existsSync(join(root, ".git"))) {
    return undefined;
  }
  const git = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  return git.exitCode === 0
    ? git.stdout
        .toString("utf8")
        .split("\0")
        .filter((rel) => rel.length > 0)
    : undefined;
}

function walkFiles(root: string, excluded: Excluded): ReadonlyArray<string> {
  const out: Array<string> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = normalizePath(relative(root, full));
      if (entry.isSymbolicLink() || excluded(rel)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  if (existsSync(root)) {
    walk(root);
  }
  return out;
}

function listFiles(
  root: string,
  files: ReadonlyArray<string> | undefined,
  excluded: Excluded,
): ReadonlyArray<string> {
  return (files ?? gitFiles(root) ?? walkFiles(root, excluded))
    .map(normalizePath)
    .filter((rel) => !excluded(rel))
    .toSorted();
}

function isBinaryFile(full: string): boolean {
  const fd = openSync(full, "r");
  try {
    const sample = Buffer.allocUnsafe(BINARY_SNIFF_BYTES);
    const bytesRead = readSync(fd, sample, 0, BINARY_SNIFF_BYTES, 0);
    return sample.subarray(0, bytesRead).includes(0);
  } finally {
    closeSync(fd);
  }
}

function readText(full: string): string | undefined {
  if (lstatSync(full, { throwIfNoEntry: false })?.isFile() !== true) {
    return undefined;
  }
  return isBinaryFile(full) ? undefined : readFileSync(full, "utf8");
}

function proseFinding(rule: ProseRuleId, file: string, line: number, detail: string): ProseFinding {
  return { level: "fail", rule, file, line, detail, fix: PROSE_RULE_META[rule].ways[0].text };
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

function checkEmDashLines(
  relPath: string,
  lines: ReadonlyArray<string>,
  findings: Array<ProseFinding>,
): void {
  for (const [index, text] of lines.entries()) {
    if (text.includes(EM_DASH)) {
      findings.push(
        proseFinding("starship/no-em-dash", relPath, index + 1, "em-dash character is banned"),
      );
    }
  }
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
        findings.push(
          proseFinding(rule.id, relPath, block.startLine, `${rule.detail} ("${match[0].trim()}")`),
        );
      }
    }
  }
}

export function checkProse(root: string, options: CheckProseOptions = {}): ProseReport {
  const excluded = excludedBy(options.exclude ?? []);
  const findings: Array<ProseFinding> = [];
  let scannedFiles = 0;
  let markdownFiles = 0;

  for (const rel of listFiles(root, options.files, excluded)) {
    const content = readText(join(root, rel));
    if (content === undefined) {
      continue;
    }
    scannedFiles++;
    const lines = content.split("\n");
    if (content.includes(EM_DASH)) {
      checkEmDashLines(rel, lines, findings);
    }
    if (MARKDOWN_EXTENSIONS.has(extname(rel).toLowerCase())) {
      markdownFiles++;
      checkMarkdownLines(rel, lines, findings);
    }
  }

  return { scannedFiles, markdownFiles, findings };
}
