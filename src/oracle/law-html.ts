import { Array } from "effect";
import type { RuleRow, RuleSide, TextChange } from "./law-diff.ts";
import { countRules, rowNote, UNCHANGED_TEXT, visibleText } from "./law-diff.ts";
import { LAW_PAGE_STYLE } from "./law-page-style.ts";
import type { LawSection, LawsReport, LawStatus, LawView } from "./law-view.ts";
import {
  featureBefore,
  isPending,
  lawSections,
  layerName,
  packageBefore,
  pendingOf,
  placeOf,
  reviewLaw,
  statementSize,
  summarizeLaws,
} from "./law-view.ts";
import { BODY_DRIFT_CHANGE, ORACLE_LOCK_COMMAND } from "./lock.ts";

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const esc = Bun.escapeHTML;

function statusLabel(status: LawStatus): string {
  return `<span class="status ${status}">${status === "added" ? "new" : status}</span>`;
}

function sideHtml({ spans }: RuleSide, tag: "ins" | "del"): string {
  return Array.join(
    Array.map(spans, ({ text, mark }) =>
      mark === "same" ? esc(text) : `<${tag} class="${mark}">${esc(text)}</${tag}>`,
    ),
    "",
  );
}

type Line = {
  readonly kind: string;
  readonly number?: number | undefined;
  readonly label?: string;
  readonly sign?: "-" | "+";
  readonly side: RuleSide;
  readonly note?: string;
};

function lineHtml({ kind, number, label = "", sign, side, note = "" }: Line): string {
  const text = sideHtml(side, sign === "-" ? "del" : "ins");
  return `<div class="row ${kind}${side.bullet ? " b" : ""}"><span class="n">${number ?? ""}</span><span class="k">${label}</span><span class="s">${sign ?? ""}</span><span class="t">${text}${note}</span></div>`;
}

function rowHtml(row: RuleRow): string {
  const { change, number, before, after } = row;
  const text = rowNote(row);
  const note = text.length === 0 ? "" : `<span class="was">${text}</span>`;
  switch (change) {
    case "same":
      return row.movedFrom === undefined
        ? lineHtml({ kind: "same", number, side: after, note })
        : lineHtml({ kind: "moved", number, label: "moved", side: after, note });
    case "new":
      return lineHtml({ kind: "new", number, label: "new", sign: "+", side: after });
    case "gone":
      return lineHtml({ kind: "gone", label: "gone", sign: "-", side: before });
    default: {
      const old = lineHtml({
        kind: `minus ${change}`,
        number,
        label: change,
        sign: "-",
        side: before,
      });
      const next = lineHtml({ kind: `plus ${change}`, sign: "+", side: after, note });
      return `<div class="pair">${old}${next}</div>`;
    }
  }
}

function rowsHtml(rows: ReadonlyArray<RuleRow>, whole = false): string {
  return `<div class="rows${whole ? " whole" : ""}">${Array.join(Array.map(rows, rowHtml), "\n")}</div>`;
}

function statementHtml(view: LawView, { rows, state }: TextChange): string {
  if (state !== "changed") {
    return `<details><summary class="facts">Statement: ${UNCHANGED_TEXT[state]}</summary>${rowsHtml(rows)}</details>`;
  }
  return view.status === "changed"
    ? `<p class="facts">Rules: ${countRules(rows)}</p>${rowsHtml(rows)}`
    : rowsHtml(rows, true);
}

function textHtml(text: string): string {
  return `<div class="text">${esc(visibleText(text))}</div>`;
}

function limitsHtml(view: LawView, { rows, state }: TextChange): string {
  if (rows.length === 0) {
    return `<span class="dim">none</span>`;
  }
  const text = textHtml(view.limits ?? "");
  return view.status !== "changed" || state === "changed"
    ? text
    : `<details><summary>${UNCHANGED_TEXT[state]}</summary>${text}</details>`;
}

function entry(name: string, value: string, mono = false): string {
  return `<dt>${name}</dt><dd${mono ? ' class="mono"' : ""}>${value}</dd>`;
}

function sourceHtml(view: LawView): string {
  if (view.file === undefined) {
    return entry("At", `<span class="dim">no longer in an oracle file</span>`);
  }
  const owns =
    view.owns.length === 0
      ? `<span class="dim">no entries resolved statically</span>`
      : Array.join(
          Array.map(view.owns, (name) => `<div>${esc(name)}</div>`),
          "",
        );
  return entry("Owns", owns, view.owns.length > 0) + entry("At", esc(placeOf(view)), true);
}

function lawHtml(view: LawView, cap: number | undefined): string {
  const { statement, limits } = reviewLaw(view);
  const from = packageBefore(view);
  const moved = featureBefore(view);
  const badge =
    moved === undefined
      ? ""
      : ` <span class="feature-move">feature: ${esc(`${moved.from} -> ${moved.to}`)}</span>`;
  const limitsDiffer = view.status === "changed" && limits.state === "changed";
  const meta = Array.join(
    [
      from === undefined
        ? ""
        : entry(
            "Package",
            `<div class="gone">- ${esc(from)}</div><div class="new">+ ${esc(view.package)}</div>`,
            true,
          ),
      limitsDiffer ? "" : entry("Limits", limitsHtml(view, limits)),
      sourceHtml(view),
    ],
    "",
  );
  return `<details class="law" open id="${esc(view.id)}">
<summary><span class="law-title">${esc(view.id)} ${statusLabel(view.status)}${badge}</span><span class="budget">${statementSize(view, cap)}</span></summary>
${statementHtml(view, statement)}
${limitsDiffer ? `<p class="subhead">Limits: ${countRules(limits.rows)}</p>${rowsHtml(limits.rows)}` : ""}
<dl class="meta">${meta}</dl>
</details>`;
}

function indexHtml(view: LawView): string {
  const { statement, limits } = reviewLaw(view);
  const facts =
    view.status === "changed"
      ? [
          ...(statement.state === "changed" ? [countRules(statement.rows)] : []),
          ...(statement.state === "layout" ? [UNCHANGED_TEXT.layout] : []),
          ...(limits.state === "same" ? [] : ["limits changed"]),
          ...(packageBefore(view) === undefined ? [] : ["package changed"]),
          ...(featureBefore(view) === undefined ? [] : ["feature changed"]),
        ]
      : [`${statement.rows.length} rule(s)`];
  return `<li><a href="#${encodeURIComponent(view.id)}">${esc(view.id)}</a>${statusLabel(view.status)}<span class="dim">${Array.join(facts, "; ")}</span></li>`;
}

function featureHtml({ title, slug, count, summary }: LawSection): string {
  const badge = slug === undefined ? "" : ` <code class="slug">${esc(slug)}</code>`;
  const size = count === undefined ? "" : ` <span class="dim">${count}</span>`;
  const text = summary === undefined ? "" : `<p>${esc(summary)}</p>`;
  return `<div class="feature"><h3>${esc(title)}${badge}${size}</h3>${text}</div>\n`;
}

function sectionsHtml(views: ReadonlyArray<LawView>, cap: number | undefined): string {
  let place = "";
  return Array.join(
    Array.map(lawSections(views), (section) => {
      const [view] = section.views;
      const here = `${layerName(view.kind)} · ${view.package}`;
      const heading = here === place ? "" : `<h2 class="group">${esc(here)}</h2>\n`;
      place = here;
      const laws = Array.map(section.views, (law) => lawHtml(law, cap));
      return `${heading}${view.byFeature ? featureHtml(section) : ""}${Array.join(laws, "\n")}`;
    }),
    "\n",
  );
}

function approvalHtml(
  report: LawsReport,
  pending: ReadonlyArray<LawView>,
  lockFile: string,
): string {
  const first = pending[0];
  if (first === undefined) {
    return `<p>No law differs from <code>${lockFile}</code>.</p>`;
  }
  const elsewhere =
    report.pendingElsewhere === 0
      ? ""
      : `<p class="warn">This page leaves out ${report.pendingElsewhere} more pending law(s), which <code>${ORACLE_LOCK_COMMAND}</code> would lock too. Review them before you approve.</p>`;
  return `<section class="approve"><h2>Approve ${pending.length} pending law(s)</h2>${elsewhere}<p>Reply that you approve these laws, and the agent runs <code>${ORACLE_LOCK_COMMAND}</code>. To refuse one rule, name the law and the rule number, for example <code>${esc(first.id)} 1</code>.</p><p class="dim">This page changes nothing. Never edit <code>${lockFile}</code> by hand.</p></section>`;
}

function bodyDriftHtml(views: ReadonlyArray<LawView>): string {
  const drifted = Array.filter(views, (view) => view.bodyChanged);
  const items = Array.map(
    drifted,
    (view) =>
      `<li><b>${esc(view.id)}</b> <code>${esc(placeOf(view))}</code> <span class="dim">${esc(view.package)}</span></li>`,
  );
  return drifted.length === 0
    ? ""
    : `<section class="approve" id="body-drift"><h2>${drifted.length} oracle body change(s) without a law-text diff</h2><p>For each law below, ${BODY_DRIFT_CHANGE}. Ask what the oracle now expects before you approve. This notice fails nothing, and <code>${ORACLE_LOCK_COMMAND}</code> clears it.</p><ul>${Array.join(items, "")}</ul></section>`;
}

const CONTROLS = `<div class="toolbar">
<p class="dim">Solid marks show added or dropped words. Dotted underlines show moved words and fillers. An <b>edit</b> adds, moves, or swaps words. A <b>trim</b> drops repeated words or changes fillers.</p>
<label class="toggle"><input id="changes-only" type="checkbox" autocomplete="off"> Changes only</label>
</div>
<p class="focus-warn">Unchanged rules are hidden. Clear "Changes only" to read each law in full before you approve.</p>`;

export function renderLawsHtml(report: LawsReport): string {
  const summary = summarizeLaws(report.views);
  const pending = Array.filter(report.views, isPending);
  const drifted = Array.filter(report.views, (view) => view.bodyChanged).length;
  const repo = esc(report.repo);
  const counts = Array.join(
    [
      ...(summary.added === 0 ? [] : [`<span class="c-add">${summary.added} new</span>`]),
      ...(summary.changed === 0 ? [] : [`<span class="c-chg">${summary.changed} changed</span>`]),
      ...(summary.removed === 0 ? [] : [`<span class="c-cut">${summary.removed} removed</span>`]),
      `${summary.locked} locked`,
      ...(drifted === 0 ? [] : [`<a href="#body-drift">${drifted} oracle body change(s)</a>`]),
    ],
    " · ",
  );
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="color-scheme" content="light dark">
<title>Starship law review: ${repo}</title>
<style>${LAW_PAGE_STYLE}</style>
</head>
<body>
<header>
<div class="top"><h1>${pendingOf(summary)} law(s) to review in ${repo}</h1><span class="counts">${counts}</span></div>
${summary.changed === 0 ? "" : CONTROLS}
<ul class="index">${Array.join(Array.map(pending, indexHtml), "")}</ul>
</header>
<main>
${sectionsHtml(pending, report.maxStatementChars)}
${bodyDriftHtml(report.views)}
${approvalHtml(report, pending, esc(report.lockFile ?? "oracles.lock"))}
</main>
</body>
</html>
`;
}
