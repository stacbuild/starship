import { Array, Function, Option, Order, String } from "effect";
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
  return String.replaceAll("\\", "/")(path);
}

function excludedBy(patterns: ReadonlyArray<string>): Excluded {
  return (relPath) => {
    const segments = String.split(relPath, "/");
    return (
      Array.some(segments, (segment) => DEFAULT_IGNORED_SEGMENTS.has(segment)) ||
      DEFAULT_IGNORED_FILES.has(Option.getOrUndefined(String.at(-1)(segments)) ?? "") ||
      Array.some(
        DEFAULT_IGNORED_PREFIXES,
        (prefix) => relPath === prefix || String.startsWith(`${prefix}/`)(relPath),
      ) ||
      Array.some(patterns, (pattern) => matchGlobWithin(pattern, relPath))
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
    ? Array.filter(String.split(git.stdout.toString("utf8"), "\0"), (rel) => rel.length > 0)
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
  return Array.sort(
    Array.filter(
      Array.map(files ?? gitFiles(root) ?? walkFiles(root, excluded), normalizePath),
      (rel) => !excluded(rel),
    ),
    Order.String,
  );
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

function indexOfFrom(text: string, search: string, start: number): number {
  const found = String.indexOf(search)(String.slice(start)(text));
  return Option.isSome(found) ? start + found.value : -1;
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
      const closeIndex = indexOfFrom(text, String.repeat(ticks)("`"), i + ticks);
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
  return String.trim(
    String.replaceAll(
      /\s+/g,
      " ",
    )(
      String.replaceAll(
        /(^|[\s(])'[^']+'(?=$|[\s).,;:!?])/g,
        "$1 ",
      )(
        String.replaceAll(
          /\u201c[^\u201d]*\u201d/g,
          " ",
        )(
          String.replaceAll(
            /"[^"]*"/g,
            " ",
          )(
            String.replaceAll(
              /https?:\/\/\S+/g,
              " ",
            )(String.replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")(stripInlineCodeSpans(text))),
          ),
        ),
      ),
    ),
  );
}

function findFrontmatterEnd(lines: ReadonlyArray<string>): number {
  const first = lines[0];
  if (first === undefined || String.trim(first) !== "---") {
    return -1;
  }
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line !== undefined && String.trim(line) === "---") {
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
    const prose = scrubInlineProse(Array.join(currentLines, " "));
    if (prose.length > 0) {
      blocks.push({ startLine: currentStart, text: prose });
    }
    currentLines = [];
  };

  for (let i = startIndex; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const trimmed = String.trim(rawLine);

    if (fenceChar === undefined) {
      const open = Option.getOrNull(String.match(/^(`{3,}|~{3,})/)(trimmed));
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

    if (String.startsWith("|")(trimmed)) {
      flush();
      if (/^\|[\s:|-]+\|?$/.test(trimmed)) {
        continue;
      }
      const cells = Array.filter(
        Array.map(String.split(String.replaceAll(/^\||\|$/g, "")(trimmed), "|"), (cell) =>
          scrubInlineProse(cell),
        ),
        (cell) => cell.length > 0,
      );
      for (const cell of cells) {
        blocks.push({ startLine: i + 1, text: cell });
      }
      continue;
    }

    const isBlockStart = /^(?:#{1,6}\s+|(?:[-*+]|\d+\.)\s+|>\s*)/.test(trimmed);
    const cleaned = String.replace(
      /^>\s*/,
      "",
    )(String.replace(/^(?:[-*+]|\d+\.)\s+/, "")(String.replace(/^#{1,6}\s+/, "")(trimmed)));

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
    if (String.includes(EM_DASH)(text)) {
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
      const match = Option.getOrNull(String.match(rule.pattern)(block.text));
      if (match !== null) {
        findings.push(
          proseFinding(
            rule.id,
            relPath,
            block.startLine,
            `${rule.detail} ("${String.trim(match[0])}")`,
          ),
        );
      }
    }
  }
}

export const checkProse: {
  (options?: CheckProseOptions): (root: string) => ProseReport;
  (root: string, options?: CheckProseOptions): ProseReport;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (root: string, options: CheckProseOptions = {}): ProseReport => {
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
      const lines = String.split(content, "\n");
      if (String.includes(EM_DASH)(content)) {
        checkEmDashLines(rel, lines, findings);
      }
      if (MARKDOWN_EXTENSIONS.has(String.toLowerCase(extname(rel)))) {
        markdownFiles++;
        checkMarkdownLines(rel, lines, findings);
      }
    }

    return { scannedFiles, markdownFiles, findings };
  },
);
