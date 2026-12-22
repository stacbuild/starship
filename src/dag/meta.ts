import type { RuleMeta } from "../core/index.ts";

export const DAG_RULE_META = {
  "starship/config": {
    id: "starship/config",
    why: "starship.config.ts is the one place that declares every workspace's kind, so every check reads the same architecture.",
    ways: [
      { safety: "safe", text: "Fix the error the message names in starship.config.ts." },
      {
        safety: "care",
        text: "Create starship.config.ts at the repository root with Starship.define and Starship.core() or Starship.boundaries().",
      },
    ],
    example: {
      finding:
        "starship.config.ts is invalid: packs must include Starship.core() (every layer) or Starship.boundaries() (Layer 1)",
      fixed: "packs: [Starship.core(), ...] in starship.config.ts",
    },
  },
  "starship/workspace-manifest": {
    id: "starship/workspace-manifest",
    why: "Every workspace package.json is a readable JSON object with a unique name and no kind of its own, so discovery sees each package once.",
    ways: [
      { safety: "safe", text: "Fix the package.json field the message names." },
      {
        safety: "safe",
        text: 'Delete a leftover "starship" block; starship.config.ts declares the kind.',
      },
    ],
    example: {
      finding: 'packages/orders/package.json declares a "starship" block',
      fixed: 'the block is gone, and "@acme/orders": { kind: "domain" } sits in starship.config.ts',
    },
  },
  "starship/duplicate-name": {
    id: "starship/duplicate-name",
    why: "Package names identify workspaces in dependencies and in starship.config.ts, so two workspaces never share one.",
    ways: [{ safety: "safe", text: "Rename one of the packages and update its dependents." }],
    example: {
      finding: 'package name "@acme/orders" is also declared by legacy/orders/package.json',
      fixed: "legacy/orders is named @acme/legacy-orders",
    },
  },
  "starship/unknown-dependency": {
    id: "starship/unknown-dependency",
    why: "A workspace: dependency names a package in this repository, so a typo never resolves to nothing.",
    ways: [
      { safety: "safe", text: "Fix the dependency's package name." },
      { safety: "care", text: "Add the missing workspace to the root package.json workspaces." },
    ],
    example: {
      finding:
        'dependencies names "@acme/ordrs" with "workspace:*", but no workspace has that name',
      fixed: '"@acme/orders": "workspace:*"',
    },
  },
  "starship/ui-server-paths": {
    id: "starship/ui-server-paths",
    why: "Each ui.serverPaths entry matches a server-only file in the ui package, so the browser boundary never exempts a path that does not exist.",
    ways: [
      { safety: "safe", text: "Point the entry at the package's server files, or remove it." },
      { safety: "care", text: "Move the package's server modules under one declared path." },
    ],
    example: {
      finding: 'ui.serverPaths entry "src/server" matches no file in apps/web',
      fixed: 'serverPaths: ["src/server.ts"]',
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type DagRuleId = keyof typeof DAG_RULE_META;
