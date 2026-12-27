import type { RuleRow, RuleSide, Span } from "./law-diff.ts";
import { rowNote } from "./law-diff.ts";
import { wrapLawText, wrapWords } from "./law-wrap.ts";

export const LAW_WIDTH = 96;

export const LAW_INDENT = " ".repeat(6);

const LABEL_WIDTH = 9;

const GUTTER = LAW_INDENT.length + LABEL_WIDTH;

type Tone = "plain" | "dim" | "bold" | "add" | "cut" | "move";

const CODES: Readonly<Record<Tone, string>> = {
  plain: "",
  dim: "2",
  bold: "1",
  add: "32",
  cut: "31",
  move: "33",
};

const UNDERLINE = "4";

export type Paint = (text: string, ...tones: ReadonlyArray<Tone>) => string;

function sgr(text: string, codes: ReadonlyArray<string>): string {
  const set = codes.filter((code) => code.length > 0);
  return set.length === 0 || text.trim().length === 0
    ? text
    : `\u001B[${set.join(";")}m${text}\u001B[0m`;
}

export function painter(color: boolean): Paint {
  return (text, ...tones) =>
    color
      ? sgr(
          text,
          tones.map((tone) => CODES[tone]),
        )
      : text;
}

type Look = {
  readonly sign: "-" | "+" | " ";
  readonly tone: Tone;
  readonly signTone: Tone;
};

const SAME: Look = { sign: " ", tone: "dim", signTone: "plain" };
const MOVED: Look = { sign: " ", tone: "move", signTone: "plain" };
const NEW: Look = { sign: "+", tone: "add", signTone: "add" };
const GONE: Look = { sign: "-", tone: "cut", signTone: "cut" };
const BEFORE: Look = { sign: "-", tone: "dim", signTone: "cut" };
const AFTER: Look = { sign: "+", tone: "plain", signTone: "add" };

function sliceSpans(spans: ReadonlyArray<Span>, start: number, end: number): ReadonlyArray<Span> {
  let at = 0;
  return spans.flatMap(({ text, mark }) => {
    const part = text.slice(Math.max(0, start - at), Math.max(0, end - at));
    at += text.length;
    return part.length === 0 ? [] : [{ text: part, mark }];
  });
}

function underline(spans: ReadonlyArray<Span>): string {
  const signs: Readonly<Record<Span["mark"], string>> = { same: " ", loud: "^", quiet: "~" };
  return spans
    .map(({ text, mark }) => signs[mark].repeat(Bun.stringWidth(text)))
    .join("")
    .trimEnd();
}

function paintSpan({ text, mark }: Span, look: Look): string {
  if (mark === "loud") {
    return sgr(text, [CODES.bold, CODES[look.signTone]]);
  }
  return sgr(text, [CODES[look.tone], mark === "quiet" ? UNDERLINE : ""]);
}

function sideLines(
  head: string,
  look: Look,
  side: RuleSide,
  color: boolean,
): ReadonlyArray<string> {
  const paint = painter(color);
  const hang = side.bullet ? 2 : 0;
  const text = side.spans.map((span) => span.text).join("");
  let start = 0;
  return wrapWords(text, LAW_WIDTH - GUTTER - 2 - hang).flatMap((line, index) => {
    const spans = sliceSpans(side.spans, start, start + line.length);
    start += line.length + 1;
    const first = index === 0;
    const lead = first ? head : " ".repeat(GUTTER);
    const sign = first ? `${paint(look.sign, look.signTone)} ` : "  ";
    const dot = hang === 0 ? "" : first ? `${paint("•", look.tone)} ` : "  ";
    const body = color ? spans.map((span) => paintSpan(span, look)).join("") : line;
    const marks = color ? "" : underline(spans);
    return [
      `${lead}${sign}${dot}${body}`.trimEnd(),
      ...(marks.length === 0 ? [] : [`${" ".repeat(GUTTER + 2 + hang)}${marks}`]),
    ];
  });
}

function headOf(row: RuleRow, label: string, tones: ReadonlyArray<Tone>, paint: Paint): string {
  const number = String(row.number ?? "").padStart(2);
  return `${LAW_INDENT}${paint(number, "dim")} ${paint(label.padEnd(5), ...tones)} `;
}

export function rowLines(
  row: RuleRow,
  options: { readonly color: boolean; readonly labels: boolean },
): ReadonlyArray<string> {
  const { color, labels } = options;
  const paint = painter(color);
  const after: RuleSide = {
    bullet: row.after.bullet,
    spans: [...row.after.spans, { text: rowNote(row), mark: "same" }],
  };
  switch (row.change) {
    case "same":
      return row.movedFrom === undefined
        ? sideLines(headOf(row, "", [], paint), SAME, after, color)
        : sideLines(headOf(row, "moved", ["move", "bold"], paint), MOVED, after, color);
    case "new":
      return sideLines(headOf(row, labels ? "new" : "", ["add", "bold"], paint), NEW, after, color);
    case "gone":
      return sideLines(
        headOf(row, labels ? "gone" : "", ["cut", "bold"], paint),
        GONE,
        row.before,
        color,
      );
    default:
      return [
        ...sideLines(
          headOf(row, row.change, [row.change === "trim" ? "dim" : "bold"], paint),
          BEFORE,
          row.before,
          color,
        ),
        ...sideLines(" ".repeat(GUTTER), AFTER, after, color),
      ];
  }
}

export type Field = {
  readonly text: string;
  readonly sign?: "-" | "+" | " ";
  readonly tone?: Tone;
};

export function fieldLines(
  label: string,
  fields: ReadonlyArray<Field>,
  paint: Paint,
): ReadonlyArray<string> {
  return fields.flatMap(({ text, sign = " ", tone = "dim" }, index) =>
    wrapLawText(text, LAW_WIDTH - GUTTER - 2).map((line, at) => {
      const name = index === 0 && at === 0 ? label : "";
      const value = `${at === 0 ? sign : " "} ${line}`.trimEnd();
      return `${LAW_INDENT}${paint(name.padEnd(LABEL_WIDTH), "dim")}${paint(value, tone)}`.trimEnd();
    }),
  );
}
