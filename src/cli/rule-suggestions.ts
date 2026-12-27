import type { RuleMeta } from "../core/index.ts";

const MAX_SUGGESTIONS = 3;
const MIN_COVERAGE = 0.5;
const MIN_SPELLING = 0.7;
const TEXT_WORD_SCORE = 0.5;
const PLUGIN_SCORE = 0.25;
const NEAR_BEST = 0.8;

const FILLER_WORDS: ReadonlySet<string> = new Set(["no", "require", "in", "of", "per", "the"]);

function pluginOf(id: string): string {
  return id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "";
}

function nameOf(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1).toLowerCase();
}

function wordsOf(text: string): ReadonlySet<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word))
      .filter((word) => word.length > 0 && !FILLER_WORDS.has(word)),
  );
}

function pairsOf(name: string): ReadonlyArray<string> {
  return Array.from({ length: Math.max(0, name.length - 1) }, (_, at) => name.slice(at, at + 2));
}

function spelling(a: string, b: string): number {
  const left = pairsOf(a);
  const right = [...pairsOf(b)];
  const total = left.length + right.length;
  const shared = left.filter((pair) => {
    const at = right.indexOf(pair);
    if (at !== -1) {
      right.splice(at, 1);
    }
    return at !== -1;
  }).length;
  return total === 0 ? 0 : (2 * shared) / total;
}

function meaning(asked: ReadonlySet<string>, rule: RuleMeta): number {
  const inName = wordsOf(nameOf(rule.id));
  const inText = wordsOf(
    [rule.why, rule.example?.finding ?? "", ...rule.ways.map((way) => way.text)].join(" "),
  );
  const words = [...asked];
  if (!words.some((word) => inName.has(word))) {
    return 0;
  }
  const covered = words.reduce(
    (sum, word) => sum + (inName.has(word) ? 1 : inText.has(word) ? TEXT_WORD_SCORE : 0),
    0,
  );
  return covered / words.length;
}

function closeness(ruleId: string, rule: RuleMeta): number {
  const spelled = spelling(nameOf(ruleId), nameOf(rule.id));
  const meant = meaning(wordsOf(nameOf(ruleId)), rule);
  return spelled < MIN_SPELLING && meant < MIN_COVERAGE
    ? 0
    : Math.max(spelled, meant) + (pluginOf(ruleId) === pluginOf(rule.id) ? PLUGIN_SCORE : 0);
}

function closestRules(ruleId: string, rules: ReadonlyArray<RuleMeta>): ReadonlyArray<string> {
  const ranked = rules
    .flatMap((rule) => {
      const score = closeness(ruleId, rule);
      return score > 0 ? [{ id: rule.id, score }] : [];
    })
    .toSorted((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const best = ranked[0]?.score ?? 0;
  return ranked
    .filter(({ score }) => score >= best * NEAR_BEST)
    .slice(0, MAX_SUGGESTIONS)
    .map(({ id }) => id);
}

export function didYouMean(ruleId: string, rules: ReadonlyArray<RuleMeta>): string {
  const closest = closestRules(ruleId, rules);
  return closest.length === 0 ? "" : ` Did you mean ${closest.join(" or ")}?`;
}
