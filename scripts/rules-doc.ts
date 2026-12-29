import { Array, String } from "effect";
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
  return Array.join(
    Array.map(String.split(text, CODE_SPAN), (part, index) =>
      index % 2 === 1
        ? part
        : String.replaceAll(MARKDOWN_PUNCTUATION, globalThis.String.raw`\$&`)(part),
    ),
    "",
  );
}

function ruleSection(meta: RuleMeta): ReadonlyArray<string> {
  return [
    `### \`${meta.id}\``,
    "",
    prose(meta.why),
    "",
    "Fixes:",
    "",
    ...Array.map(meta.ways, (way) => `- \`[${way.safety}]\` ${prose(way.text)}`),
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
  return [`## \`${source.title}\``, "", ...Array.flatMap(source.rules, ruleSection)];
}

function renderRulesDoc(sources: ReadonlyArray<RuleSource>): string {
  const modules = Array.filter(sources, (source) => source.rules.length > 0);
  const total = Array.reduce(modules, 0, (count, source) => count + source.rules.length);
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
    ...Array.map(modules, (source) => `| \`${source.title}\` | ${source.rules.length} |`),
    "",
    ...Array.flatMap(modules, moduleSection),
  ];
  return `${String.replaceAll(EM_DASH, globalThis.String.raw`\u2014`)(String.trimEnd(Array.join(lines, "\n")))}\n`;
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
