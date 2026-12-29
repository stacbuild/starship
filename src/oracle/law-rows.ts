import { Array, Function, String } from "effect";
import type { RuleRow, RuleSide, Span } from "./law-diff.ts";
import { rowNote } from "./law-diff.ts";
import { wrapLawText, wrapWords } from "./law-wrap.ts";

export const LAW_WIDTH = 96;

export const LAW_INDENT = String.repeat(6)(" ");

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
  const set = Array.filter(codes, (code) => code.length > 0);
  return set.length === 0 || String.trim(text).length === 0
    ? text
    : `\u001B[${Array.join(set, ";")}m${text}\u001B[0m`;
}

export function painter(color: boolean): Paint {
  return (text, ...tones) =>
    color
      ? sgr(
          text,
          Array.map(tones, (tone) => CODES[tone]),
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
  return Array.flatMap(spans, ({ text, mark }) => {
    const part = String.slice(Math.max(0, start - at), Math.max(0, end - at))(text);
    at += text.length;
    return part.length === 0 ? [] : [{ text: part, mark }];
  });
}

function underline(spans: ReadonlyArray<Span>): string {
  const signs: Readonly<Record<Span["mark"], string>> = { same: " ", loud: "^", quiet: "~" };
  return String.trimEnd(
    Array.join(
      Array.map(spans, ({ text, mark }) => String.repeat(Bun.stringWidth(text))(signs[mark])),
      "",
    ),
  );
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
  const text = Array.join(
    Array.map(side.spans, (span) => span.text),
    "",
  );
  let start = 0;
  return Array.flatMap(wrapWords(text, LAW_WIDTH - GUTTER - 2 - hang), (line, index) => {
    const spans = sliceSpans(side.spans, start, start + line.length);
    start += line.length + 1;
    const first = index === 0;
    const lead = first ? head : String.repeat(GUTTER)(" ");
    const sign = first ? `${paint(look.sign, look.signTone)} ` : "  ";
    const dot = hang === 0 ? "" : first ? `${paint("•", look.tone)} ` : "  ";
    const body = color
      ? Array.join(
          Array.map(spans, (span) => paintSpan(span, look)),
          "",
        )
      : line;
    const marks = color ? "" : underline(spans);
    return [
      String.trimEnd(`${lead}${sign}${dot}${body}`),
      ...(marks.length === 0 ? [] : [`${String.repeat(GUTTER + 2 + hang)(" ")}${marks}`]),
    ];
  });
}

function headOf(row: RuleRow, label: string, tones: ReadonlyArray<Tone>, paint: Paint): string {
  const number = String.padStart(2)(globalThis.String(row.number ?? ""));
  return `${LAW_INDENT}${paint(number, "dim")} ${paint(String.padEnd(5)(label), ...tones)} `;
}

export const rowLines: {
  (options: {
    readonly color: boolean;
    readonly labels: boolean;
  }): (row: RuleRow) => ReadonlyArray<string>;
  (
    row: RuleRow,
    options: { readonly color: boolean; readonly labels: boolean },
  ): ReadonlyArray<string>;
} = Function.dual(
  2,
  (
    row: RuleRow,
    options: { readonly color: boolean; readonly labels: boolean },
  ): ReadonlyArray<string> => {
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
        return sideLines(
          headOf(row, labels ? "new" : "", ["add", "bold"], paint),
          NEW,
          after,
          color,
        );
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
          ...sideLines(String.repeat(GUTTER)(" "), AFTER, after, color),
        ];
    }
  },
);

export type Field = {
  readonly text: string;
  readonly sign?: "-" | "+" | " ";
  readonly tone?: Tone;
};

export const fieldLines: {
  (fields: ReadonlyArray<Field>, paint: Paint): (label: string) => ReadonlyArray<string>;
  (label: string, fields: ReadonlyArray<Field>, paint: Paint): ReadonlyArray<string>;
} = Function.dual(
  3,
  (label: string, fields: ReadonlyArray<Field>, paint: Paint): ReadonlyArray<string> =>
    Array.flatMap(fields, ({ text, sign = " ", tone = "dim" }, index) =>
      Array.map(wrapLawText(text, LAW_WIDTH - GUTTER - 2), (line, at) => {
        const name = index === 0 && at === 0 ? label : "";
        const value = String.trimEnd(`${at === 0 ? sign : " "} ${line}`);
        return String.trimEnd(
          `${LAW_INDENT}${paint(String.padEnd(LABEL_WIDTH)(name), "dim")}${paint(value, tone)}`,
        );
      }),
    ),
);
