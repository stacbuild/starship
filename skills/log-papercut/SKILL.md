---
name: log-papercut
description: Record unexpected repository friction (confusing APIs, stale docs, broken scripts, flaky tooling, or missing guardrails) into `papercuts.yaml` instead of silently building a workaround. Use whenever you hit surprising friction during a task, including Starship friction such as a `starship check` error you worked around, a misleading finding, or a skill that was wrong or hard to follow.
---

# Log Papercut

When you encounter unexpected friction in the repository (a confusing API,
stale doc, awkward test setup, broken script, or a gap where a lint rule or
helper would have saved time), **do not** silently leave an inline workaround
comment or swallow the annoyance.

## Log one when any of these happened

- `starship check`, `lint`, or `oracle` failed, and you got past it with a
  workaround instead of the fix `starship explain` names.
- A finding, a rule message, or a skill was wrong, unclear, or contradicted
  another one.
- You tried the same command or fix three times before it worked.

Check this list once before you finish a task. One entry takes a minute, and
`papercuts.yaml` never blocks a pull request.

## What belongs here vs. elsewhere

- **Unplanned friction you just stumbled on** → append to root `papercuts.yaml`
  (this skill).
- **Planned temporary scaffolding with a retirement trigger** → use the
  `sunsets` skill (`sunsets.yaml`), not `papercuts.yaml`.
- **Actual bug in your current task's scope** → fix it directly.

## How to log one

Append one concise, schema-validated entry to root `papercuts.yaml`:

```yaml
- id: short-kebab-case-id
  date: "YYYY-MM-DD"
  area: tooling
  where: "path/or/command"
  hit: "One sentence describing what went wrong or wasted turns."
  suggested_fix: "One sentence proposing the structural fix (API, lint rule, doc, or script)."
```

Allowed `area` values: `api`, `architecture`, `ci`, `db`, `docs`, `lint`,
`oracle`, `setup`, `testing`, `tooling`, `other`.

Keep entries brief and factual. Do not derail your main task to redesign
unrelated systems unless asked. Log the papercut, run `starship check`
to confirm valid schema, and finish your task cleanly.

## Triaging papercuts

Run `starship papercut triage` to group open entries by `area`. Push recurring
friction up the inverted pyramid (better API, lint rule, doc update, or script
fix), then delete the resolved entries from `papercuts.yaml` in the same PR.
