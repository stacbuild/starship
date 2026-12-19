---
name: writing
description: Write crisp, direct, human-sounding engineering documentation, PR descriptions, and chat replies without AI filler. Use when writing or editing docs, READMEs, ADRs, PR summaries, or technical replies.
---

# Writing (docs and chat)

Write plain, direct engineering prose. Mechanical tells are checked by
`starship check`; this skill covers the structure and voice judgment a
linter cannot verify.

## Core rules (docs and chat)

1. **Lead with the decision, answer, command, or failure.** Put context and
   proof after. Skip conversational openers and wrap-up platitudes.
2. **Zero em-dashes.** Use periods, colons, commas, or parentheses naturally.
   In UI empty cells, use `-` or an explicit label such as `None` or
   `Unavailable`.
3. **State each fact once.** Skip staged contrast pairs, inflated verbs,
   trailing commentary clauses, hype adjectives, and three-item abstract noun
   lists.
4. **Use plain verbs and repeat exact names.** Prefer *is*, *has*, *runs*,
   *breaks*, and *calls*. Repeat the real type, package, or command name
   (`Layer`, `packages/billing`, `starship check`) instead of cycling
   synonyms.
5. **Apply the portability test.** If a sentence could be pasted into a random
   repository unchanged, cut it or ground it in a concrete file, flag, type,
   error, or failure mode.
6. **Preserve every factual claim.** Never invent numbers, benchmarks, or
   details not in the source files, diff, or test output. When cleaning up
   linter-flagged prose, rewrite only the flagged spans and keep all numbers,
   flags, and file names intact.

## Documentation and PR descriptions

- Pick one Diataxis mode before writing: **tutorial**, **how-to**,
  **reference**, or **explanation**. Do not bolt on "Why this matters" or
  "Future prospects" endings.
- Use sentence-case headings and no decorative heading emoji.
- For procedures, use second person, present tense, active voice, and put the
  condition before the instruction. Cut filler adverbs (*simply*, *just*,
  *easily*, *quickly*).
- Run `starship check` after editing Markdown and fix every flagged
  span.

## Chat replies to humans

- Sound like a sharp peer engineer: contractions, direct "you", short and
  medium sentence rhythm, no apologetic openers, and no preachy closers.
- **Answer only what was asked.** Do not pad a short reply by dumping unrelated
  repository rules or checklists just to sound thorough.
- End on the last concrete fact or next action.
