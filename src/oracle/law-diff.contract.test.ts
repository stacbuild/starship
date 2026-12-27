import { describe, expect, test } from "bun:test";
import type { RuleRow, RuleSide } from "./law-diff.ts";
import { changeOf, countRules, rowNote, visibleText } from "./law-diff.ts";
import { lines } from "./runner.testkit.ts";

const MARKS = { same: ["", ""], loud: ["[", "]"], quiet: ["(", ")"] } as const;

function marked({ bullet, spans }: RuleSide): string {
  const text = spans.map((span) => MARKS[span.mark].join(span.text)).join("");
  return bullet ? `- ${text}` : text;
}

function plain({ bullet, spans }: RuleSide): string {
  return `${bullet ? "- " : ""}${spans.map((span) => span.text).join("")}`;
}

function shown(row: RuleRow): ReadonlyArray<string | number | undefined> {
  const from = row.movedFrom === undefined ? [] : [`was ${row.movedFrom}`];
  if (row.change === "gone") {
    return ["gone", undefined, marked(row.before)];
  }
  return row.change === "edit" || row.change === "trim"
    ? [row.change, row.number, marked(row.before), marked(row.after), ...from]
    : [row.change, row.number, marked(row.after), ...from];
}

function diff(before: string | undefined, after: string | undefined) {
  return changeOf(before, after).rows.map(shown);
}

function kinds(before: string, after: string) {
  return diff(before, after).map(([kind]) => kind);
}

describe("changeOf", () => {
  test("splits a law into its lines, and a line into sentences and clauses, but keeps a bullet whole", () => {
    expect(
      diff("", lines("A refund pays:", "- Once. Never twice.", "", "Cards only. No cash.")),
    ).toEqual([
      ["new", 1, "A refund pays:"],
      ["new", 2, "- Once. Never twice."],
      ["new", 3, "Cards only."],
      ["new", 4, "No cash."],
    ]);
    expect(diff("up to six laws; names are fixed.", undefined)).toEqual([
      ["gone", undefined, "up to six laws;"],
      ["gone", undefined, "names are fixed."],
    ]);
    expect(changeOf(undefined, undefined)).toEqual({ rows: [], state: "same" });
  });

  test("reports a law that only rewraps as a layout change, and still names the one word a rewrap changes", () => {
    const before = "For every order, a refund pays\nthe paid amount once.\n- Cards only.";
    const rewrapped = "For every order, a refund\npays the paid amount once.\n\n- Cards only.";
    expect(changeOf(before, before).state).toBe("same");
    expect(changeOf(before, rewrapped).state).toBe("layout");
    expect(diff(before, rewrapped.replace("once", "twice"))).toEqual([
      [
        "edit",
        1,
        "For every order, a refund pays the paid amount [once].",
        "For every order, a refund pays the paid amount [twice].",
      ],
      ["same", 2, "- Cards only."],
    ]);
  });

  test("keeps unchanged rules in place around an added and a removed rule", () => {
    const change = changeOf(
      lines("A refund:", "- pays the order once.", "- names its payment.", "Cash waits."),
      lines("A refund:", "- pays the order once.", "- balances the ledger.", "Cash waits."),
    );
    expect(change.rows.map(shown)).toEqual([
      ["same", 1, "A refund:"],
      ["same", 2, "- pays the order once."],
      ["gone", undefined, "- names its payment."],
      ["new", 3, "- balances the ledger."],
      ["same", 4, "Cash waits."],
    ]);
    expect(countRules(change.rows)).toBe("1 new, 1 gone, 3 same");
  });

  test("names the old number of a rule that moved, and marks a moved rule that also changed", () => {
    const first = "- the card network refuses the refund.";
    const second = "- the order has no payment yet.";
    const third = "- the ledger is closed for the month.";
    const swapped = changeOf(lines(first, second, third), lines(second, third, first));
    expect(swapped.state).toBe("changed");
    expect(swapped.rows.map(shown)).toEqual([
      ["same", 1, second],
      ["same", 2, third],
      ["same", 3, first, "was 1"],
    ]);
    expect(countRules(swapped.rows)).toBe("1 moved, 2 same");
    expect(
      diff(lines(first, second, third), lines(second, third, first.replace("card", "bank"))).at(-1),
    ).toEqual([
      "edit",
      3,
      "- the [card] network refuses the refund.",
      "- the [bank] network refuses the refund.",
      "was 1",
    ]);
  });

  test("marks added and dropped words loud, and moved phrases and fillers quiet", () => {
    expect(
      diff(
        "- Missing, when the guard is absent and the repository needs it.",
        "- Missing, when the repository needs an absent guard.",
      ),
    ).toEqual([
      [
        "edit",
        1,
        "- Missing, when the (guard is absent) [and] (the) repository needs (it).",
        "- Missing, when the repository needs (an absent guard).",
      ],
    ]);
  });

  test("calls a rule trimmed only when it drops repeated words or changes fillers", () => {
    expect(
      kinds(
        "A slice outside its database lacks the database pack.",
        "A slice outside its database lacks its pack.",
      ),
    ).toEqual(["trim"]);
    expect(kinds("The file has allowed contract paths.", "The file has allowed paths.")).toEqual([
      "edit",
    ]);
    expect(kinds("A refund pays only paid orders.", "A refund pays paid orders.")).toEqual([
      "edit",
    ]);
    expect(kinds("A refund never pays an order twice.", "A refund pays an order twice.")).toEqual([
      "edit",
    ]);
  });

  test("marks a changed number, limiting word, or comparison sign loud", () => {
    expect(diff("A total < limit passes the check.", "A total > limit passes the check.")).toEqual([
      ["edit", 1, "A total [<] limit passes the check.", "A total [>] limit passes the check."],
    ]);
    expect(diff("A client retries a call 2 times.", "A client retries a call 3 times.")).toEqual([
      ["edit", 1, "A client retries a call [2] times.", "A client retries a call [3] times."],
    ]);
  });

  test("notes a sentence that became a bullet without calling its words changed, and pairs a reworded one", () => {
    const before = "A refund pays once. The ledger stores codes and session tokens only as hashes.";
    const bullets =
      "- A refund pays once.\n- The ledger stores codes and session tokens only as hashes.";
    const layout = changeOf(before, bullets);
    expect(layout.state).toBe("layout");
    expect(layout.rows.map(rowNote)).toEqual([" (now a bullet)", " (now a bullet)"]);
    expect(changeOf(bullets, before).rows.map(rowNote)).toEqual([
      " (no longer a bullet)",
      " (no longer a bullet)",
    ]);
    expect(diff(before, bullets.replace(" and session tokens", ""))).toEqual([
      ["same", 1, "- A refund pays once."],
      [
        "edit",
        2,
        "The ledger stores codes [and session tokens] only as hashes.",
        "- The ledger stores codes only as hashes.",
      ],
    ]);
  });

  test("shows two rules that share few words as one gone and one new", () => {
    expect(
      diff(
        "Every paid order gets one refund from the card network before noon.",
        "A paid clerk may close the network account and archive each order later.",
      ).map(([kind]) => kind),
    ).toEqual(["gone", "new"]);
  });

  test("keeps every word of both laws in its rows", () => {
    const before = [
      "Order of refusals:",
      "- a: no card (or cash)…",
      "- b: `x-y` is 3.5% off.",
    ].join("\n");
    const after = ["Order of refusals:", "- b: `x-y` is 4.5% off.", "- c: no 日本 card."].join(
      "\n",
    );
    const { rows } = changeOf(before, after);
    const texts = (side: "before" | "after") =>
      rows
        .filter((row) => row.change !== (side === "before" ? "new" : "gone"))
        .map((row) => plain(row[side]));
    expect(texts("after")).toEqual(after.split("\n"));
    expect(texts("before").toSorted()).toEqual(before.split("\n").toSorted());
  });

  test("spells out control and direction characters that could hide text from the reviewer", () => {
    expect(visibleText("a\u001B[8mb\u202Ec\nd")).toBe("a\\u{1B}[8mb\\u{202E}c\nd");
    expect(diff("", "A refund pays \u001B[2Ktwice.")).toEqual([
      ["new", 1, String.raw`A refund pays \u{1B}[2Ktwice.`],
    ]);
  });
});
