import { Array, Function, Option, Order, String } from "effect";
import type { Dirent } from "node:fs";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { CompiledPolicy, CompiledWorkspace } from "../core/index.ts";

export type ContextFinding = {
  readonly level: "fail" | "warn";
  readonly file: string;
  readonly detail: string;
  readonly fix?: string;
};

export type ContextReport = {
  readonly checkedFiles: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<ContextFinding>;
};

export type CheckContextOptions = {
  readonly agentsMaxLines?: number | undefined;
  readonly contextMapMaxLines?: number | undefined;
  readonly domainGlossaryMaxLines?: number | undefined;
};

const DEFAULT_AGENTS_MAX_LINES = 150;
const DEFAULT_CONTEXT_MAP_MAX_LINES = 100;
const DEFAULT_DOMAIN_CONTEXT_MAX_LINES = 300;
const CAP_WARNING_SHARE = 0.9;
const EXTERNAL_LINK_PREFIX = /^(?:https?:|mailto:|file:|tel:|#)/i;
const README_FILE = "README.md";
const DOCS_DIR = "docs";
const SKIPPED_DOC_DIRS = new Set(["node_modules"]);

export const INIT_TEMPLATE_PLACEHOLDERS: ReadonlyArray<string> = [
  "<Project Name>",
  "<One-paragraph summary of the system, stack, and deployment cadence.>",
  "<What this workspace owns>",
  "<Term>",
  "<One-to-two sentence exact definition matching schema and API types.>",
  "<domain-name>",
  "<What business capability this domain owns, and what it explicitly does NOT own.>",
];

export function needsContextDoc(workspace: CompiledWorkspace): boolean {
  return workspace.kind === "domain" || (workspace.kind === "vendor" && workspace.db !== undefined);
}

function countLines(content: string): number {
  const trimmed = String.endsWith("\n")(content) ? String.slice(0, -1)(content) : content;
  if (trimmed.length === 0) {
    return 0;
  }
  return String.split(trimmed, "\n").length;
}

function stripFencedCodeBlocks(markdown: string): string {
  const lines = String.split(markdown, "\n");
  const out: Array<string> = [];
  let fenceChar: string | undefined;
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = String.trimStart(line);
    if (fenceChar === undefined) {
      const open = Option.getOrNull(String.match(/^(`{3,}|~{3,})/)(trimmed));
      if (open !== null && open[1] !== undefined) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      out.push(line);
    } else {
      const closePattern = fenceChar === "`" ? /^`+\s*$/ : /^~+\s*$/;
      if (closePattern.test(trimmed) && String.trim(trimmed).length >= fenceLen) {
        fenceChar = undefined;
        fenceLen = 0;
      }
    }
  }
  return Array.join(out, "\n");
}

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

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

function extractInlineLinkTargets(text: string): ReadonlyArray<string> {
  const targets: Array<string> = [];
  let i = 0;
  while (i < text.length) {
    const bracket = indexOfFrom(text, "](", i);
    if (bracket === -1) {
      break;
    }
    let j = bracket + 2;
    while (j < text.length && text[j] === " ") {
      j++;
    }
    if (text[j] === "<") {
      const endAngle = indexOfFrom(text, ">", j + 1);
      if (endAngle !== -1) {
        targets.push(String.trim(String.slice(j + 1, endAngle)(text)));
        i = endAngle + 1;
        continue;
      }
    }
    let depth = 0;
    const start = j;
    while (j < text.length) {
      const ch = text[j];
      if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        if (depth === 0) {
          break;
        }
        depth--;
      } else if (depth === 0 && (ch === " " || ch === "\t" || ch === "\n")) {
        break;
      }
      j++;
    }
    const raw = String.trim(String.slice(start, j)(text));
    if (raw.length > 0) {
      targets.push(raw);
    }
    i = j + 1;
  }
  return targets;
}

function relativeLinkTargets(markdown: string): ReadonlyArray<string> {
  const stripped = stripInlineCodeSpans(stripFencedCodeBlocks(markdown));
  const rawTargets: Array<string> = [...extractInlineLinkTargets(stripped)];

  for (const match of String.matchAll(/^\s*\[[^\]]+\]:\s*<?([^\s>]+)>?/gm)(stripped)) {
    if (match[1] !== undefined) {
      rawTargets.push(match[1]);
    }
  }

  const targets: Array<string> = [];
  for (const raw of rawTargets) {
    if (EXTERNAL_LINK_PREFIX.test(raw)) {
      continue;
    }
    const clean = String.replace(/[?#].*$/, "")(raw);
    if (clean.length === 0) {
      continue;
    }
    try {
      targets.push(decodeURIComponent(clean));
    } catch {
      targets.push(clean);
    }
  }
  return targets;
}

function existsWithExactCase(targetPath: string, root: string): boolean {
  if (!existsSync(targetPath)) {
    return false;
  }
  const rel = relative(root, targetPath);
  if (String.startsWith("..")(rel) || rel.length === 0) {
    return true;
  }
  let current = root;
  for (const segment of String.split(rel, /[/\\]/)) {
    if (segment.length === 0 || segment === ".") {
      continue;
    }
    const entries = readdirSync(current);
    if (!entries.includes(segment)) {
      return false;
    }
    current = join(current, segment);
  }
  return existsSync(current) && basename(current) === basename(targetPath);
}

function escapeRegExp(value: string): string {
  return String.replaceAll(/[.*+?^${}()|[\]\\]/g, globalThis.String.raw`\$&`)(value);
}

function mentionsExactIdentifier(markdown: string, token: string): boolean {
  const pattern = new RegExp(`(?:^|[\\s\`(|\\[])${escapeRegExp(token)}(?=$|[\\s\`)|\\],;:])`, "m");
  return pattern.test(markdown);
}

function linkFindings(
  root: string,
  relPath: string,
  content: string,
): ReadonlyArray<ContextFinding> {
  const baseDir = dirname(join(root, relPath));
  return Array.flatMap(relativeLinkTargets(content), (target): ReadonlyArray<ContextFinding> => {
    const resolved = String.startsWith("/")(target)
      ? resolve(root, String.slice(1)(target))
      : resolve(baseDir, target);
    if (String.startsWith("..")(relative(root, resolved))) {
      return [
        {
          level: "fail",
          file: relPath,
          detail: `relative link escapes repository root: ${target}`,
          fix: `Keep local links inside the repository in ${relPath}.`,
        },
      ];
    }
    return existsWithExactCase(resolved, root)
      ? []
      : [
          {
            level: "fail",
            file: relPath,
            detail: `broken relative link: ${target}`,
            fix: `Update or remove the link to ${target} in ${relPath}.`,
          },
        ];
  });
}

function placeholderFindings(relPath: string, content: string): ReadonlyArray<ContextFinding> {
  const prose = stripInlineCodeSpans(stripFencedCodeBlocks(content));
  return Array.flatMap(INIT_TEMPLATE_PLACEHOLDERS, (token): ReadonlyArray<ContextFinding> =>
    String.includes(token)(prose)
      ? [
          {
            level: "fail",
            file: relPath,
            detail: `unfilled template placeholder: ${token}`,
            fix: `Replace ${token} in ${relPath} with real repository information.`,
          },
        ]
      : [],
  );
}

type LineCap = { readonly max: number; readonly warnFrom?: number };

function lineCapFindings(
  relPath: string,
  lines: number,
  cap: LineCap,
): ReadonlyArray<ContextFinding> {
  const move = `Move detail out of ${relPath} into a companion doc it links to, or tighten its older prose`;
  if (lines > cap.max) {
    return [
      {
        level: "fail",
        file: relPath,
        detail: `${lines} lines exceeds the ${cap.max}-line cap`,
        fix: `${move}. Keep the rules you just added: never delete or revert them to get under the cap.`,
      },
    ];
  }
  return cap.warnFrom === undefined || lines < cap.warnFrom
    ? []
    : [
        {
          level: "warn",
          file: relPath,
          detail: `${lines} of ${cap.max} lines used, close to the ${cap.max}-line cap`,
          fix: `${move}, before the next rule you add hits the cap.`,
        },
      ];
}

function checkMarkdownFile(
  root: string,
  relPath: string,
  cap: LineCap | undefined,
  findings: Array<ContextFinding>,
): string | undefined {
  const fullPath = join(root, relPath);
  if (!existsSync(fullPath)) {
    findings.push({
      level: "fail",
      file: relPath,
      detail: "missing required context-plane file",
      fix: "Run `starship init` or add the missing CONTEXT.md document (every domain and every vendor that owns a db slice has one).",
    });
    return undefined;
  }

  const content = readFileSync(fullPath, "utf8");
  const lines = countLines(content);
  if (lines === 0) {
    findings.push({
      level: "fail",
      file: relPath,
      detail: "file is empty",
    });
    return content;
  }

  findings.push(
    ...(cap === undefined ? [] : lineCapFindings(relPath, lines, cap)),
    ...linkFindings(root, relPath, content),
    ...placeholderFindings(relPath, content),
  );
  return content;
}

function markdownFilesUnder(root: string, rel: string): ReadonlyArray<string> {
  const dir = join(root, rel);
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return [];
  }
  const entries: ReadonlyArray<Dirent> = Array.sort(
    readdirSync(dir, { withFileTypes: true }),
    Order.mapInput(localeOrder, (entry: Dirent) => entry.name),
  );
  return Array.flatMap(entries, (entry) => {
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      return String.startsWith(".")(entry.name) || SKIPPED_DOC_DIRS.has(entry.name)
        ? []
        : markdownFilesUnder(root, child);
    }
    return entry.isFile() && String.endsWith(".md")(entry.name) ? [child] : [];
  });
}

function linkedDocs(root: string): ReadonlyArray<string> {
  return [
    ...(existsSync(join(root, README_FILE)) ? [README_FILE] : []),
    ...markdownFilesUnder(root, DOCS_DIR),
  ];
}

export const checkContext: {
  (
    policy: Pick<CompiledPolicy, "workspaces">,
    options?: CheckContextOptions,
  ): (root: string) => ContextReport;
  (
    root: string,
    policy: Pick<CompiledPolicy, "workspaces">,
    options?: CheckContextOptions,
  ): ContextReport;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (
    root: string,
    policy: Pick<CompiledPolicy, "workspaces">,
    options: CheckContextOptions = {},
  ): ContextReport => {
    const agentsMax = options.agentsMaxLines ?? DEFAULT_AGENTS_MAX_LINES;
    const contextMapMax = options.contextMapMaxLines ?? DEFAULT_CONTEXT_MAP_MAX_LINES;
    const domainMax = options.domainGlossaryMaxLines ?? DEFAULT_DOMAIN_CONTEXT_MAX_LINES;

    const domainCap = { max: domainMax, warnFrom: Math.floor(domainMax * CAP_WARNING_SHARE) };

    const checkedFiles: Array<string> = ["AGENTS.md", "CONTEXT-MAP.md", "GLOSSARY.md"];
    const findings: Array<ContextFinding> = [];

    checkMarkdownFile(root, "AGENTS.md", { max: agentsMax }, findings);
    const contextMap = checkMarkdownFile(root, "CONTEXT-MAP.md", { max: contextMapMax }, findings);
    checkMarkdownFile(root, "GLOSSARY.md", undefined, findings);

    for (const workspace of Array.filter(policy.workspaces, needsContextDoc)) {
      const dir = String.replaceAll("\\", "/")(workspace.dir);
      const contextRel = dir === "." ? "CONTEXT.md" : `${dir}/CONTEXT.md`;
      checkedFiles.push(contextRel);
      checkMarkdownFile(root, contextRel, domainCap, findings);

      if (
        contextMap !== undefined &&
        !mentionsExactIdentifier(contextMap, dir) &&
        !mentionsExactIdentifier(contextMap, workspace.name)
      ) {
        findings.push({
          level: "fail",
          file: "CONTEXT-MAP.md",
          detail: `${workspace.kind} workspace \`${dir}\` is missing from CONTEXT-MAP.md`,
          fix: `Add a row for \`${dir}\` in CONTEXT-MAP.md.`,
        });
      }
    }

    for (const doc of linkedDocs(root)) {
      checkedFiles.push(doc);
      findings.push(...linkFindings(root, doc, readFileSync(join(root, doc), "utf8")));
    }

    return { checkedFiles, findings };
  },
);
