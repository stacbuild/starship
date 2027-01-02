export const LAW_PAGE_STYLE = `
:root {
  color-scheme: light dark;
  --r-fg: var(--foreground, light-dark(#1f2328, #e6edf3));
  --r-dim: color-mix(in oklab, var(--r-fg) 64%, transparent);
  --r-line: var(--border, light-dark(#d5dbe1, #343b44));
  --r-add: light-dark(#0e6027, #56d364);
  --r-add-bg: light-dark(#e6f7ea, #122a1c);
  --r-add-word: light-dark(#b4ecc0, #1f5f35);
  --r-cut: light-dark(#a40e26, #ff8f87);
  --r-cut-bg: light-dark(#fdecec, #33171b);
  --r-cut-word: light-dark(#fbc7c5, #74292c);
  --r-move: light-dark(#8a5300, #e3b341);
  --r-move-bg: light-dark(#fff6df, #2b2210);
  --r-link: var(--primary, light-dark(#2457a7, #8cb8ff));
  --r-mono: var(--font-mono, ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace);
}
* { box-sizing: border-box; }
body {
  margin: 0 auto;
  max-width: 58rem;
  padding: 0.75rem 0.25rem 2rem;
  color: var(--r-fg);
  font: 14.5px/1.52 var(--font-sans, system-ui, -apple-system, sans-serif);
  overflow-wrap: anywhere;
}
header { padding-bottom: 0.85rem; }
.top {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.35rem 1rem;
}
h1 { font-size: 1.25rem; line-height: 1.3; margin: 0; letter-spacing: -0.02em; }
.counts { font: 600 0.85rem/1.4 var(--r-mono); color: var(--r-dim); }
.counts .c-add { color: var(--r-add); }
.counts .c-chg { color: var(--r-move); }
.counts .c-cut { color: var(--r-cut); }
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.35rem 1.25rem;
  margin-top: 0.4rem;
}
.toolbar > p { flex: 1 1 22rem; }
.dim { color: var(--r-dim); font-size: 0.88rem; }
p { margin: 0.2rem 0; }
code, .mono { font-family: var(--r-mono); font-size: 0.85em; }
a { color: var(--r-link); text-underline-offset: 0.2em; }
label.toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.85rem;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
}
label.toggle input { margin: 0; accent-color: var(--r-link); }
.focus-warn, .warn {
  margin: 0.55rem 0 0;
  padding: 0.35rem 0.6rem;
  border-left: 3px solid var(--r-move);
  background: var(--r-move-bg);
  color: var(--r-move);
  font-size: 0.85rem;
  font-weight: 600;
  border-radius: 3px;
}
.focus-warn { display: none; }
@media screen {
  body:has(#changes-only:checked) .row.same { display: none; }
  body:has(#changes-only:checked) .focus-warn { display: block; }
}
ul.index {
  list-style: none;
  margin: 0.75rem 0 0;
  padding: 0;
  border-top: 1px solid var(--r-line);
}
ul.index li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.15rem 0.7rem;
  padding: 0.32rem 0;
  border-bottom: 1px solid var(--r-line);
  font-size: 0.9rem;
}
ul.index a { font-weight: 600; color: inherit; text-decoration-color: var(--r-line); }
ul.index a:hover { color: var(--r-link); text-decoration-color: currentColor; }
h2.group {
  font: 600 0.78rem/1.4 var(--r-mono);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--r-dim);
  margin: 1.8rem 0 0.3rem;
}
.feature { margin: 1.1rem 0 0.55rem; }
.feature h3 {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.2rem 0.55rem;
  margin: 0;
  font-size: 1.1rem;
  line-height: 1.35;
}
.feature h3 .dim { font-weight: 400; }
.slug, .feature-move {
  border: 1px solid var(--r-line);
  border-radius: 4px;
  padding: 0.05rem 0.35rem;
  font: 500 0.78rem/1.4 var(--r-mono);
}
.feature-move { border-color: var(--r-move); background: var(--r-move-bg); color: var(--r-move); }
details.law {
  border-top: 1px solid var(--r-line);
  padding: 0.75rem 0 0.9rem;
  scroll-margin-top: 0.5rem;
}
details.law > summary {
  cursor: pointer;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.2rem 0.75rem;
  list-style: none;
}
details.law > summary::-webkit-details-marker { display: none; }
.law-title { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem; font-weight: 650; font-size: 1.02rem; }
.law-title::before { content: "\\25BE"; color: var(--r-dim); font-size: 0.8em; }
details.law:not([open]) .law-title::before { content: "\\25B8"; }
.status { font: 600 0.78rem/1 var(--r-mono); text-transform: uppercase; letter-spacing: 0.02em; }
.status.added { color: var(--r-add); }
.status.changed { color: var(--r-move); }
.status.removed { color: var(--r-cut); }
.budget { font: 500 0.8rem/1.3 var(--r-mono); color: var(--r-dim); font-variant-numeric: tabular-nums; }
.facts { margin: 0.2rem 0 0.55rem; font-size: 0.86rem; color: var(--r-dim); }
.subhead { margin: 0.8rem 0 0.3rem; font-size: 0.84rem; font-weight: 600; color: var(--r-dim); }
.rows { display: flex; flex-direction: column; }
.pair { margin: 0.18rem 0; }
.row {
  display: grid;
  grid-template-columns: 1.65rem 3.35rem 1.05rem minmax(0, 1fr);
  padding: 0.14rem 0.4rem 0.14rem 0.25rem;
  align-items: baseline;
  border-left: 3px solid transparent;
  border-radius: 2px;
}
.row > .n { color: var(--r-dim); font: 500 0.78rem/1.5 var(--r-mono); font-variant-numeric: tabular-nums; text-align: right; padding-right: 0.35rem; user-select: none; }
.row > .k { font: 600 0.75rem/1.5 var(--r-mono); user-select: none; }
.row > .s { font: 600 0.82rem/1.5 var(--r-mono); user-select: none; }
.row.b > .t { padding-left: 0.95rem; position: relative; }
.row.b > .t::before { content: "\\2022"; position: absolute; left: 0.15rem; color: var(--r-dim); }
.row.same { color: var(--r-dim); }
.row.new { background: var(--r-add-bg); border-left-color: var(--r-add); margin: 0.14rem 0; }
.row.new > .k, .row.new > .s, .row.plus > .s { color: var(--r-add); }
.row.gone { background: var(--r-cut-bg); border-left-color: var(--r-cut); margin: 0.14rem 0; }
.row.gone > .k, .row.gone > .s, .row.minus > .s { color: var(--r-cut); }
.row.moved { background: var(--r-move-bg); border-left-color: var(--r-move); margin: 0.14rem 0; }
.row.moved > .k, .was { color: var(--r-move); font-weight: 550; }
.row.minus { border-left-color: var(--r-cut-word); }
.row.plus { border-left-color: var(--r-add-word); }
.row.minus > .t { color: var(--r-dim); }
.row.trim > .k { color: var(--r-dim); font-weight: 500; }
.row.trim del.loud, .row.trim ins.loud { opacity: 0.78; }
.rows.whole { border-radius: 3px; overflow: hidden; }
.rows.whole .row {
  grid-template-columns: 1.65rem 1.05rem minmax(0, 1fr);
  margin: 0;
  border-radius: 0;
}
.rows.whole .row > .k { display: none; }
ins, del {
  text-decoration: none;
  border-radius: 3px;
  padding: 0.04em 0.12em;
  margin: 0 -0.06em;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
ins.loud { background: var(--r-add-word); color: var(--r-fg); font-weight: 620; }
del.loud { background: var(--r-cut-word); color: var(--r-fg); text-decoration: line-through; text-decoration-thickness: 1px; }
ins.quiet, del.quiet { text-decoration: underline dotted; text-underline-offset: 0.24em; text-decoration-thickness: 1.2px; }
ins.quiet { text-decoration-color: var(--r-add); }
del.quiet { text-decoration-color: var(--r-cut); }
dl.meta {
  display: grid;
  grid-template-columns: 4.8rem minmax(0, 1fr);
  gap: 0.3rem 0.6rem;
  margin: 0.7rem 0 0;
  padding: 0.5rem 0 0;
  border-top: 1px dashed var(--r-line);
  font-size: 0.88rem;
}
dl.meta dt { color: var(--r-dim); font-weight: 500; }
dl.meta dd { margin: 0; min-width: 0; }
.text { white-space: pre-line; }
dl.meta dd .new { color: var(--r-add); }
dl.meta dd .gone { color: var(--r-cut); }
dl.meta details > summary { cursor: pointer; color: var(--r-dim); }
.approve {
  margin-top: 1.8rem;
  border: 1px solid var(--r-line);
  border-radius: var(--radius, 6px);
  padding: 0.9rem 1rem;
}
.approve h2 { margin: 0 0 0.3rem; font-size: 0.98rem; font-weight: 650; }
.pick {
  user-select: all;
  -webkit-user-select: all;
  border: 1px solid var(--r-line);
  border-radius: 4px;
  padding: 0.1rem 0.4rem;
}
@media (max-width: 34rem) {
  body { font-size: 14px; }
  .row { grid-template-columns: 1.35rem 2.95rem 0.9rem minmax(0, 1fr); padding-inline: 0.15rem; }
  .rows.whole .row { grid-template-columns: 1.35rem 0.9rem minmax(0, 1fr); }
  dl.meta { grid-template-columns: 1fr; gap: 0.1rem; }
  dl.meta dd { margin-bottom: 0.35rem; }
}
@media print {
  label.toggle, ul.index, .focus-warn { display: none !important; }
  .row.same { display: grid !important; }
  details.law { break-inside: avoid; }
  .feature { break-after: avoid; }
}
`;
