import type { RuleMeta } from "../core/index.ts";

type RuleWay = RuleMeta["ways"][number];

const BY_CONCERN =
  "Move only what remains, by concern: a business rule to a domain package; observability or PII scrubbing, HTTP rate limits or caches, retries, polling, or sweeps, and token signing to a platform package, with serviceOnly when only services use it; a contract or pure rule that two or more workspaces use, or that browser code needs, to a shared package. Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (*-contracts) package.";

export const SPLIT_JSX_SECTIONS: RuleWay = {
  safety: "care",
  text: "In .tsx ui components, split conditional JSX sections into focused subcomponents, keep the labels and predicates of one component in its own file, and extract only view-model rules into a shared package.",
};

export const SPLIT_COMPONENT: RuleWay = {
  safety: "care",
  text: "Split a component along its visible sections into focused subcomponents, starting in the same module, and move state and effects into a hook. Keep the labels and copy of one component beside it, never in a shared package.",
};

export const SHELL_LINT_RULE_META = {
  "starship/thin-shell": {
    id: "starship/thin-shell",
    why: "Service and ui code is a shell: it calls ports, decodes results, and hands values to pure functions. No oracle owns it, so a decision there goes unchecked. Starship.thinShell() caps each function's cognitive complexity, 8 in service and ui workspaces by default: if, switch, loops, catch, and ?: add 1 plus their nesting depth, while else, else if, each change of && or || operator, and labeled jumps add 1. Nested functions score on their own, and a file's code outside functions scores as one unit.",
    ways: [
      {
        safety: "care",
        text: `First simplify in place: return early, map over data instead of branching inside loops, or split a private helper in the same file. That is the whole fix for a boot entrypoint, CLI flags, or trivial wiring. ${BY_CONCERN}`,
      },
      SPLIT_JSX_SECTIONS,
      {
        safety: "care",
        text: "When a business rule moves out, own it with an oracle, and have the shell call it and run the I/O it returns.",
      },
      {
        safety: "person",
        text: "Ask the owner to change the cap or add a path budget in Starship.thinShell(), or to record a sunset waiveLint entry while the extraction lands.",
      },
    ],
    example: {
      finding:
        "`syncPlacement` in apps/worker/src/placement.ts has cognitive complexity 9, over its thin-shell service cap of 8. Increments: line 12 (for...of +1), 13 (if +2), 14 (if +3), 15 (switch +3).",
      fixed:
        "packages/market/src/placement-rules.ts#placementDecision decides, an oracle owns it, and syncPlacement calls it and runs the I/O it names.",
    },
  },
  "starship/max-lines-per-function": {
    id: "starship/max-lines-per-function",
    why: "A service or ui function past one screen mixes wiring with decisions no oracle owns. Starship.thinShell() caps each function at 60 lines of code, and at 100 for a function that returns JSX, since markup is long without being complex. Blank and comment-only lines do not count.",
    ways: [
      {
        safety: "care",
        text: `First split the function in place: give each I/O or wiring step a named private helper in the same module. That is the whole fix for a boot entrypoint, CLI flags, or trivial wiring. ${BY_CONCERN}`,
      },
      SPLIT_COMPONENT,
      {
        safety: "person",
        text: "Ask the owner to change maxLinesPerFunction or maxLinesPerJsxFunction in Starship.thinShell(), or to record a sunset waiveLint entry while the split lands.",
      },
    ],
    example: {
      finding:
        "`OrderPage` has 131 lines of code, over the 100-line cap for a function that returns JSX.",
      fixed: "OrderPage renders OrderHeader, OrderLines, and OrderTotals",
    },
  },
  "starship/no-pure-modules-in-shell": {
    id: "starship/no-pure-modules-in-shell",
    why: "Service and ui workspaces hold no oracle tests, so a pure module there is a set of rules nothing checks, however small. Starship.thinShell() rejects a non-JSX file that exports functions while neither it nor a module of its workspace that it imports reaches I/O, an Effect service, a platform package, a browser adapter library, a runtime global, or UI. It checks every service file and the ui.serverPaths of a ui workspace by default. Browser files in ui pass, since presentation formatting, copy, and visual tokens stay there, unless checkUiBrowserPureModules: true adds them. Async code and a module that composes two or more domain or vendor packages count as shell code.",
    ways: [
      {
        safety: "care",
        text: `First fold a helper that one file uses into that file as a private function, when it is wiring, a CLI flag, or a label or predicate of one component. ${BY_CONCERN}`,
      },
      {
        safety: "care",
        text: "Move view models and local-first { sql, params } query plans into a shared package, where strict oracle ownership covers them automatically.",
      },
      {
        safety: "person",
        text: "Ask the owner to add a browser adapter package to Starship.thinShell({ browserPackages }), or record a sunset waiveLint entry while the move lands.",
      },
    ],
    example: {
      finding:
        "apps/worker/src/scrub-event.ts is a pure module in @acme/worker (service): it exports `scrubEvent` and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here.",
      fixed:
        "packages/observability/src/scrub-event.ts exports scrubEvent from @acme/observability, a platform package with serviceOnly, and apps/worker imports it from there. It never moves to a domain or shared package.",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
