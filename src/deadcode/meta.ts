import type { RuleMeta } from "../core/index.ts";

export const DEADCODE_RULE_META = {
  "starship/dead-file": {
    id: "starship/dead-file",
    why: "Every source file in a workspace is reachable from an entry (a package export, a bin, a script, a config, a test, or a file a tool loads by path), so code nothing runs never ships, rots, or misleads a reader.",
    ways: [
      { safety: "safe", text: "Delete the file." },
      {
        safety: "care",
        text: "If a tool loads the file by a path Starship cannot see, add that path to Starship.deadCode({ entry }).",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the file waits for its first caller.",
      },
    ],
    example: {
      finding: "packages/orders/src/legacy.ts is reachable from no entry",
      fixed: "packages/orders/src/legacy.ts is deleted",
    },
  },
  "starship/unused-export": {
    id: "starship/unused-export",
    why: "A module exports only what another reached module imports, so its public surface shows what callers rely on and a refactor never keeps an export alive for nobody.",
    ways: [
      { safety: "safe", text: "Drop the export keyword when the file still uses the name." },
      { safety: "safe", text: "Delete the declaration when nothing uses it." },
      {
        safety: "care",
        text: "If a tool reads the export by path, add the file to Starship.deadCode({ entry }) or ignore.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the export waits for its first caller.",
      },
    ],
    example: {
      finding:
        "packages/orders/src/total.ts exports roundCents, which no reached module imports; drop the export keyword, since the file uses it",
      fixed: "function roundCents is no longer exported",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type DeadCodeRuleId = keyof typeof DEADCODE_RULE_META;
