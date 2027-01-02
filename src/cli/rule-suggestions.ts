import { Array, Function, Option, Order, String } from "effect";
import type { RuleMeta } from "../core/index.ts";

const MAX_SUGGESTIONS = 3;
const MIN_COVERAGE = 0.5;
const MIN_SPELLING = 0.7;
const TEXT_WORD_SCORE = 0.5;
const PLUGIN_SCORE = 0.25;
const NEAR_BEST = 0.8;

const FILLER_WORDS: ReadonlySet<string> = new Set(["no", "require", "in", "of", "per", "the"]);

function pluginOf(id: string): string {
  return String.includes("/")(id)
    ? String.slice(
        0,
        Option.getOrElse(String.lastIndexOf("/")(id), () => -1),
      )(id)
    : "";
}

function nameOf(id: string): string {
  return String.toLowerCase(
    String.slice(Option.getOrElse(String.lastIndexOf("/")(id), () => -1) + 1)(id),
  );
}

function wordsOf(text: string): ReadonlySet<string> {
  return new Set(
    Array.filter(
      Array.map(String.split(String.toLowerCase(text), /[^a-z0-9]+/), (word) =>
        word.length > 3 ? String.replace(/s$/, "")(word) : word,
      ),
      (word) => word.length > 0 && !FILLER_WORDS.has(word),
    ),
  );
}

function pairsOf(name: string): ReadonlyArray<string> {
  return globalThis.Array.from({ length: Math.max(0, name.length - 1) }, (_, at) =>
    String.slice(at, at + 2)(name),
  );
}

function spelling(a: string, b: string): number {
  const left = pairsOf(a);
  const right = [...pairsOf(b)];
  const total = left.length + right.length;
  const shared = Array.filter(left, (pair) => {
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
    Array.join(
      [rule.why, rule.example?.finding ?? "", ...Array.map(rule.ways, (way) => way.text)],
      " ",
    ),
  );
  const words = [...asked];
  if (!Array.some(words, (word) => inName.has(word))) {
    return 0;
  }
  const covered = Array.reduce(
    words,
    0,
    (sum, word) => sum + (inName.has(word) ? 1 : inText.has(word) ? TEXT_WORD_SCORE : 0),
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
  const scored = Array.flatMap(rules, (rule) => {
    const score = closeness(ruleId, rule);
    return score > 0 ? [{ id: rule.id, score }] : [];
  });
  const ranked = Array.sort(
    scored,
    Order.make<{ readonly id: string; readonly score: number }>((a, b) =>
      a.score !== b.score ? (a.score > b.score ? -1 : 1) : String.localeCompare(b.id)(a.id),
    ),
  );
  const best = ranked[0]?.score ?? 0;
  return Array.map(
    Array.filter(ranked, ({ score }) => score >= best * NEAR_BEST).slice(0, MAX_SUGGESTIONS),
    ({ id }) => id,
  );
}

export const didYouMean: {
  (rules: ReadonlyArray<RuleMeta>): (ruleId: string) => string;
  (ruleId: string, rules: ReadonlyArray<RuleMeta>): string;
} = Function.dual(2, (ruleId: string, rules: ReadonlyArray<RuleMeta>): string => {
  const closest = closestRules(ruleId, rules);
  return closest.length === 0 ? "" : ` Did you mean ${Array.join(closest, " or ")}?`;
});
