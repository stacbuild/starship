import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { RuleMeta } from "@stacbuild/starship";
import type { RuleSource } from "@stacbuild/starship/cli";
import { ruleSources } from "@stacbuild/starship/cli";

const ROOT = join(import.meta.dir, "..");
const TARGET = join(ROOT, "docs/reference/rules.md");
const CODE_SPAN = /(`[^`]*`)/;
const EM_DASH = /\u2014/g;
const MARKDOWN_PUNCTUATION = /[\\*<[\]]|(?<![\dA-Za-z])_|_(?![\dA-Za-z])/g;

function prose(text: string): string {
  return text
    .split(CODE_SPAN)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replaceAll(MARKDOWN_PUNCTUATION, String.raw`\$&`),
    )
    .join("");
}

function ruleSection(meta: RuleMeta): ReadonlyArray<string> {
  return [
    `### \`${meta.id}\``,
    "",
    prose(meta.why),
    "",
    "Fixes:",
    "",
    ...meta.ways.map((way) => `- \`[${way.safety}]\` ${prose(way.text)}`),
    ...(meta.example === undefined
      ? []
      : [
          "",
          "Example:",
          "",
          "```text",
          `finding: ${meta.example.finding}`,
          `fixed:   ${meta.example.fixed}`,
          "```",
        ]),
    "",
  ];
}

function moduleSection(source: RuleSource): ReadonlyArray<string> {
  return [`## \`${source.title}\``, "", ...source.rules.flatMap(ruleSection)];
}

function renderRulesDoc(sources: ReadonlyArray<RuleSource>): string {
  const modules = sources.filter((source) => source.rules.length > 0);
  const total = modules.reduce((count, source) => count + source.rules.length, 0);
  const lines = [
    "# Rules reference",
    "",
    `Starship ships ${total} rules, grouped below by the export that reports them.`,
    "`bun run docs:rules` generates this page from each rule's `RuleMeta`, and",
    "`bun run docs:rules:check` fails CI when it drifts. `starship explain <rule-id>`",
    "prints the same text in a terminal, and `starship explain` lists every rule,",
    "including the custom rules a repository declares with `Starship.rules([...])`.",
    "",
    "| Module | Rules |",
    "| :--- | ---: |",
    ...modules.map((source) => `| \`${source.title}\` | ${source.rules.length} |`),
    "",
    ...modules.flatMap(moduleSection),
  ];
  return `${lines
    .join("\n")
    .trimEnd()
    .replaceAll(EM_DASH, String.raw`\u2014`)}\n`;
}

const rendered = renderRulesDoc(ruleSources(undefined));
const target = relative(ROOT, TARGET);
if (process.argv.includes("--check")) {
  const current = existsSync(TARGET) ? readFileSync(TARGET, "utf8") : undefined;
  if (current !== rendered) {
    process.stderr.write(`✗ ${target} is out of date; run \`bun run docs:rules\`\n`);
    process.exit(1);
  }
  process.stdout.write(`✓ ${target}: up to date\n`);
} else {
  mkdirSync(dirname(TARGET), { recursive: true });
  writeFileSync(TARGET, rendered);
  process.stdout.write(`✓ wrote ${target}\n`);
}
