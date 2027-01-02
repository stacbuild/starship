import { Array, Function, Option, Order, String } from "effect";
import { BULLET } from "./law-wrap.ts";

type Mark = "same" | "loud" | "quiet";

export type Span = { readonly text: string; readonly mark: Mark };

type RuleChange = "same" | "new" | "gone" | "edit" | "trim";

export type RuleRow = {
  readonly change: RuleChange;
  readonly number: number | undefined;
  readonly movedFrom: number | undefined;
  readonly before: RuleSide;
  readonly after: RuleSide;
};

export type RuleSide = { readonly bullet: boolean; readonly spans: ReadonlyArray<Span> };

type Token = { readonly text: string; readonly lead: string; readonly stem: string };

type Rule = {
  readonly text: string;
  readonly bullet: boolean;
  readonly tokens: ReadonlyArray<Token>;
};

type MarkedToken = { readonly token: Token; readonly changed: boolean };

type WordChange = {
  readonly before: ReadonlyArray<MarkedToken>;
  readonly after: ReadonlyArray<MarkedToken>;
  readonly beforeMarks: ReadonlyArray<Mark>;
  readonly afterMarks: ReadonlyArray<Mark>;
};

type Pair = { readonly before: number; readonly after: number; readonly words: WordChange };

const MIN_LIKENESS = 0.48;

const OTHER_BULLET_LIKENESS = 0.7;

const MIN_SHARED_WORDS = 2;

const MIN_KEPT = 0.32;

const MIN_KEPT_OF_MANY_EDITS = 0.45;

const MANY_EDITS = 3;

const TOKEN = /(\s*)([\p{L}\p{N}@]+(?:[-'._/:*#@]+[\p{L}\p{N}*]+)*|\S)/gu;

const WORD = /[\p{L}\p{N}]/u;

const DIGIT = /\p{N}/u;

const OPERATOR = /^[\p{Sm}*%!&/-]$/u;

const HIDDEN = /[^\P{C}\n]/gu;

const SENTENCE_END = /(?<=;) |(?<=[.]) (?=[\p{Lu}`])/u;

const CONTINUATION = /^\p{Ll}/u;

const CLOSED = /[.;:!?]$/;

const FILLERS: ReadonlySet<string> = new Set(
  String.split("a an the is are be it its that which this these those they their them", " "),
);

const LIMITERS: ReadonlySet<string> = new Set(
  String.split(
    Array.join(
      [
        "not no never none nothing only unless except without until exactly most least more less",
        "below above under over first last each every any all always both before after zero one two",
        "three four five six seven eight nine ten once twice must may cannot else otherwise",
      ],
      " ",
    ),
    " ",
  ),
);

function stemOf(word: string): string {
  const lower = String.toLowerCase(word);
  return LIMITERS.has(lower) || FILLERS.has(lower) || lower.length < 4
    ? lower
    : String.replace(/([^s])s$/, "$1")(String.replace(/ies$/, "y")(lower));
}

export function visibleText(text: string): string {
  let out = "";
  let lastIndex = 0;
  for (const match of String.matchAll(HIDDEN)(text)) {
    const index = match.index ?? lastIndex;
    const char = match[0];
    out += String.slice(lastIndex, index)(text);
    out += `\\u{${String.toUpperCase((Option.getOrUndefined(String.codePointAt(0)(char)) ?? 0).toString(16))}}`;
    lastIndex = index + char.length;
  }
  return out + String.slice(lastIndex)(text);
}

function ruleOf(text: string): Rule {
  const bullet = String.startsWith(BULLET)(text);
  const words = bullet ? String.slice(BULLET.length)(text) : text;
  return {
    text: words,
    bullet,
    tokens: Array.map([...String.matchAll(TOKEN)(words)], ([, lead = "", word = ""]) => ({
      text: word,
      lead,
      stem: stemOf(word),
    })),
  };
}

function rulesOf(text: string): ReadonlyArray<string> {
  const lines: Array<string> = [];
  let open = false;
  for (const line of String.split(visibleText(text), "\n")) {
    const last = lines.at(-1);
    if (open && last !== undefined && CONTINUATION.test(line)) {
      lines[lines.length - 1] = `${last} ${line}`;
    } else if (line.length > 0) {
      lines.push(line);
    }
    open = line.length > 0 && !CLOSED.test(line);
  }
  return Array.flatMap(lines, (line) =>
    String.startsWith(BULLET)(line) ? [line] : String.split(line, SENTENCE_END),
  );
}

function isWord({ text }: Token): boolean {
  return WORD.test(text);
}

function isLimiter({ stem, text }: Token): boolean {
  return LIMITERS.has(stem) || DIGIT.test(text) || OPERATOR.test(text);
}

function hasContent(token: Token): boolean {
  return OPERATOR.test(token.text) || (isWord(token) && !FILLERS.has(token.stem));
}

function contentStems(rule: Rule): ReadonlyArray<string> {
  return Array.map(Array.filter(rule.tokens, hasContent), ({ stem }) => stem);
}

function take(pool: Array<string>, stem: string): boolean {
  const at = pool.indexOf(stem);
  if (at < 0) {
    return false;
  }
  pool.splice(at, 1);
  return true;
}

function likeness(before: Rule, after: Rule): number {
  if (before.text === after.text) {
    return before.bullet === after.bullet ? 2 : 1;
  }
  const left = contentStems(before);
  const right = contentStems(after);
  const pool = [...right];
  const shared = Array.filter(left, (stem) => take(pool, stem)).length;
  const scale = before.bullet === after.bullet ? 2 : 2 * OTHER_BULLET_LIKENESS;
  return shared < MIN_SHARED_WORDS ? 0 : (scale * shared) / (left.length + right.length);
}

function markOf({ token, changed }: MarkedToken, elsewhere: Array<string>): Mark {
  if (!changed) {
    return "same";
  }
  const moved = isWord(token) && take(elsewhere, token.stem);
  return (moved ? isLimiter(token) : hasContent(token)) ? "loud" : "quiet";
}

function joinsLoudWords(
  side: ReadonlyArray<MarkedToken>,
  marks: ReadonlyArray<Mark>,
  index: number,
): boolean {
  const token = side[index]?.token;
  if (token === undefined || hasContent(token)) {
    return false;
  }
  const reachesLoud = (step: 1 | -1): boolean => {
    let at = index + step;
    let beside = side[at];
    while (marks[at] === "quiet" && beside !== undefined && !hasContent(beside.token)) {
      at += step;
      beside = side[at];
    }
    return marks[at] === "loud";
  };
  const beside = marks[index - 1] === "loud" || marks[index + 1] === "loud";
  return (
    (!isWord(token) && marks[index] === "quiet" && beside) || (reachesLoud(1) && reachesLoud(-1))
  );
}

function marksOf(
  side: ReadonlyArray<MarkedToken>,
  other: ReadonlyArray<MarkedToken>,
): ReadonlyArray<Mark> {
  const elsewhere = Array.flatMap(other, ({ token, changed }) => (changed ? [token.stem] : []));
  const marks = Array.map(side, (item) => markOf(item, elsewhere));
  return Array.map(marks, (mark, index) =>
    mark !== "loud" && joinsLoudWords(side, marks, index) ? "loud" : mark,
  );
}

function wordChange(old: Rule, next: Rule): WordChange {
  const before: Array<MarkedToken> = [];
  const after: Array<MarkedToken> = [];
  const texts = (rule: Rule) => Array.map(rule.tokens, ({ text }) => text);
  for (const run of Bun.diff.arrays(texts(old), texts(next))) {
    if (!run.added) {
      const start = before.length;
      const tokens = old.tokens.slice(start, start + run.value.length);
      before.push(...Array.map(tokens, (token) => ({ token, changed: run.removed })));
    }
    if (!run.removed) {
      const start = after.length;
      const tokens = next.tokens.slice(start, start + run.value.length);
      after.push(...Array.map(tokens, (token) => ({ token, changed: run.added })));
    }
  }
  return {
    before,
    after,
    beforeMarks: marksOf(before, after),
    afterMarks: marksOf(after, before),
  };
}

function lengthOf(side: ReadonlyArray<MarkedToken>): number {
  return Array.reduce(side, 0, (sum, { token }) => sum + token.text.length);
}

function editsIn(marks: ReadonlyArray<Mark>): number {
  return Array.filter(
    marks,
    (mark, index) => mark !== "same" && (marks[index - 1] ?? "same") === "same",
  ).length;
}

function isReadable({ before, after, beforeMarks, afterMarks }: WordChange): boolean {
  const kept =
    lengthOf(Array.filter(before, (_, index) => beforeMarks[index] === "same")) +
    lengthOf(Array.filter(after, (_, index) => afterMarks[index] === "same"));
  const share = kept / Math.max(1, lengthOf(before) + lengthOf(after));
  const many = Math.max(editsIn(beforeMarks), editsIn(afterMarks)) > MANY_EDITS;
  return share >= (many ? MIN_KEPT_OF_MANY_EDITS : MIN_KEPT);
}

const compareNum = (diff: number): -1 | 0 | 1 => (diff < 0 ? -1 : diff > 0 ? 1 : 0);

type RuleCandidate = {
  readonly before: number;
  readonly after: number;
  readonly score: number;
  readonly drift: number;
};

function pairRules(old: ReadonlyArray<Rule>, next: ReadonlyArray<Rule>): ReadonlyArray<Pair> {
  const candidates = Array.sort(
    Array.filter(
      Array.flatMap(old, (rule, before) =>
        Array.map(next, (other, after) => ({
          before,
          after,
          score: likeness(rule, other),
          drift: Math.abs(before / old.length - after / next.length),
        })),
      ),
      ({ score }) => score >= MIN_LIKENESS,
    ),
    Order.make<RuleCandidate>((a, b) =>
      compareNum(
        b.score - a.score || a.drift - b.drift || a.before - b.before || a.after - b.after,
      ),
    ),
  );
  const pairs: Array<Pair> = [];
  for (const { before, after } of candidates) {
    const from = old[before];
    const to = next[after];
    if (
      from === undefined ||
      to === undefined ||
      Array.some(pairs, (pair) => pair.before === before || pair.after === after)
    ) {
      continue;
    }
    const words = wordChange(from, to);
    if (from.text === to.text || isReadable(words)) {
      pairs.push({ before, after, words });
    }
  }
  return Array.sort(
    pairs,
    Order.make<Pair>((a, b) => compareNum(a.after - b.after)),
  );
}

function movedRules(pairs: ReadonlyArray<Pair>): ReadonlySet<number> {
  const order = Array.map(pairs, (pair) => pair.before);
  const runs = Bun.diff.arrays(Array.sort(order, Order.Number), order);
  return new Set(Array.flatMap(runs, (run) => (run.added ? run.value : [])));
}

function sideOf(rule: Rule, marks: ReadonlyArray<Mark> = []): RuleSide {
  const spans: Array<{ text: string; readonly mark: Mark }> = [];
  const add = (text: string, mark: Mark): void => {
    const last = spans.at(-1);
    if (last?.mark === mark) {
      last.text += text;
    } else if (text.length > 0) {
      spans.push({ text, mark });
    }
  };
  for (const [index, { lead, text }] of rule.tokens.entries()) {
    const mark = marks[index] ?? "same";
    add(lead, spans.at(-1)?.mark === mark ? mark : "same");
    add(text, mark);
  }
  return { bullet: rule.bullet, spans };
}

function isSubsequence(part: ReadonlyArray<string>, whole: ReadonlyArray<string>): boolean {
  let at = 0;
  for (const word of whole) {
    at += word === part[at] ? 1 : 0;
  }
  return at === part.length;
}

function isTrim(old: Rule, next: Rule, words: WordChange): boolean {
  const kept = contentStems(next);
  const changed = Array.filter([...words.before, ...words.after], (item) => item.changed);
  return (
    old.bullet === next.bullet &&
    next.text.length <= old.text.length &&
    !Array.some(changed, ({ token }) => isLimiter(token)) &&
    Array.every(contentStems(old), (stem) => kept.includes(stem)) &&
    isSubsequence(kept, contentStems(old))
  );
}

const NO_SIDE: RuleSide = { bullet: false, spans: [] };

function pairedRow(old: Rule, next: Rule, pair: Pair, moved: boolean): RuleRow {
  const same = old.text === next.text;
  const trim = !moved && isTrim(old, next, pair.words);
  return {
    change: same ? "same" : trim ? "trim" : "edit",
    number: pair.after + 1,
    movedFrom: moved ? pair.before + 1 : undefined,
    before: sideOf(old, pair.words.beforeMarks),
    after: sideOf(next, pair.words.afterMarks),
  };
}

function diffLawText(before: string, after: string): ReadonlyArray<RuleRow> {
  const old = Array.map(rulesOf(before), ruleOf);
  const next = Array.map(rulesOf(after), ruleOf);
  const pairs = pairRules(old, next);
  const moved = movedRules(pairs);
  const goneAfter = (index: number): ReadonlyArray<RuleRow> =>
    Array.flatMap(old, (rule, at) => {
      if (Array.some(pairs, (pair) => pair.before === at)) {
        return [];
      }
      const above = Array.filter(pairs, (pair) => pair.before < at && !moved.has(pair.before));
      return Math.max(-1, ...Array.map(above, (pair) => pair.after)) === index
        ? [
            {
              change: "gone",
              number: undefined,
              movedFrom: undefined,
              before: sideOf(rule),
              after: NO_SIDE,
            },
          ]
        : [];
    });
  return [
    ...goneAfter(-1),
    ...Array.flatMap(next, (rule, index) => {
      const pair = Option.getOrUndefined(Array.findFirst(pairs, (item) => item.after === index));
      const from = pair === undefined ? undefined : old[pair.before];
      const row: RuleRow =
        pair === undefined || from === undefined
          ? {
              change: "new",
              number: index + 1,
              movedFrom: undefined,
              before: NO_SIDE,
              after: sideOf(rule),
            }
          : pairedRow(from, rule, pair, moved.has(pair.before));
      return [row, ...goneAfter(index)];
    }),
  ];
}

export type TextChange = {
  readonly rows: ReadonlyArray<RuleRow>;
  readonly state: "same" | "layout" | "changed";
};

export const UNCHANGED_TEXT: Readonly<Record<Exclude<TextChange["state"], "changed">, string>> = {
  same: "unchanged",
  layout: "same words; only line breaks or bullets changed",
};

export const changeOf: {
  (after: string | undefined): (before: string | undefined) => TextChange;
  (before: string | undefined, after: string | undefined): TextChange;
} = Function.dual(2, (before: string = "", after: string = ""): TextChange => {
  const rows = diffLawText(before, after);
  return {
    rows,
    state: before === after ? "same" : Array.some(rows, isRowChanged) ? "changed" : "layout",
  };
});

export function rowNote({ change, movedFrom, before, after }: RuleRow): string {
  const notes = [
    ...(movedFrom === undefined ? [] : [`was rule ${movedFrom}`]),
    ...(change === "same" && before.bullet !== after.bullet
      ? [after.bullet ? "now a bullet" : "no longer a bullet"]
      : []),
  ];
  return notes.length === 0 ? "" : ` (${Array.join(notes, ", ")})`;
}

export function isRowChanged(row: RuleRow): boolean {
  return row.change !== "same" || row.movedFrom !== undefined;
}

export function countRules(rows: ReadonlyArray<RuleRow>): string {
  const count = (change: RuleChange): number =>
    Array.filter(rows, (row) => row.change === change).length;
  const parts: ReadonlyArray<readonly [number, string]> = [
    [count("new"), "new"],
    [count("gone"), "gone"],
    [Array.filter(rows, (row) => row.movedFrom !== undefined).length, "moved"],
    [count("edit"), "edited"],
    [count("trim"), "trimmed"],
    [Array.filter(rows, (row) => !isRowChanged(row)).length, "same"],
  ];
  return Array.join(
    Array.flatMap(parts, ([value, word]) => (value === 0 ? [] : [`${value} ${word}`])),
    ", ",
  );
}
