import type { RuleMeta } from "../core/index.ts";

export const SHELL_LINT_RULE_META = {
  "starship/thin-shell": {
    id: "starship/thin-shell",
    why: "Service and ui code is a shell: it calls ports, decodes results, and hands values to pure functions. No oracle owns it, so a decision there goes unchecked. Starship.thinShell() caps each function's cognitive complexity, 6 in service and 8 in ui workspaces by default: if, switch, loops, catch, and ?: add 1 plus their nesting depth, while else, else if, each change of && or || operator, and labeled jumps add 1. Nested functions score on their own, and a file's code outside functions scores as one unit.",
    ways: [
      {
        safety: "care",
        text: "Extract the decision into a pure function in a domain, vendor, platform, or shared package, own it with an oracle, and have the shell call it and run the I/O it returns.",
      },
      {
        safety: "care",
        text: "In .tsx ui components, split conditional JSX sections into focused subcomponents and extract pure view-model rules into a shared package.",
      },
      {
        safety: "care",
        text: "Flatten the nesting that is left: return early, and map over data instead of branching inside loops.",
      },
      {
        safety: "person",
        text: "Ask the owner to change the cap or add a path budget in Starship.thinShell(), or to record a sunset waiveLint entry while the extraction lands.",
      },
    ],
    example: {
      finding:
        "`syncPlacement` in apps/worker/src/placement.ts has cognitive complexity 9, over its thin-shell service cap of 6. Increments: line 12 (for...of +1), 13 (if +2), 14 (if +3), 15 (switch +3).",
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
        text: "Extract each decision into a pure function in a domain, vendor, or shared package, and each I/O step into a named function.",
      },
      {
        safety: "care",
        text: "Split a component along its visible sections into focused subcomponents, and move state and effects into a hook.",
      },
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
    why: "Service and ui workspaces hold no oracle tests, so a pure module there is a set of rules nothing checks, however small. Starship.thinShell() rejects a non-JSX file of a service or ui workspace that exports functions while neither it nor a module of its workspace that it imports reaches I/O, an Effect service, a platform package, a browser adapter library, a runtime global, or UI. Async code and a module that composes two or more domain or vendor packages count as shell code.",
    ways: [
      {
        safety: "care",
        text: "Move the pure functions (such as rules, view models, or local-first { sql, params } query plans) into a domain, vendor, or shared package, where strict oracle ownership covers them automatically.",
      },
      {
        safety: "care",
        text: "Fold a helper only one handler uses into that handler's file when it is wiring, not a rule.",
      },
      {
        safety: "person",
        text: "Ask the owner to add a browser adapter package to Starship.thinShell({ browserPackages }), or record a sunset waiveLint entry while the move lands.",
      },
    ],
    example: {
      finding:
        "apps/worker/src/jobs-policy.ts is a pure module in @acme/worker (service): it exports `retryDelay` and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here.",
      fixed:
        "packages/jobs/src/retry-policy.ts exports retryDelay, an oracle owns it, and apps/worker imports it from @acme/jobs",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
