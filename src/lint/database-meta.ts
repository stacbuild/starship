import type { RuleMeta } from "../core/index.ts";

export const DATABASE_LINT_RULE_META = {
  "starship/no-db-reexport": {
    id: "starship/no-db-reexport",
    why: "Lock A (starship/io-imports) finds SQL by the module a file imports. A package that re-exports drizzle-orm, kysely, @effect/sql, or a database driver gives that module a second name, so a file outside src/repo/ can build queries while it imports only a workspace package. Every workspace except tooling keeps database modules out of its exports. Type-only exports carry no I/O and pass. Until a re-export is gone, waived or not, Starship counts the package as a database module in starship/io-imports, starship/adapter-io, starship/contract-boundary, starship/no-pure-modules-in-shell, starship/file-size, and strict oracle ownership.",
    ways: [
      {
        safety: "care",
        text: "Delete the re-export and import the database module directly in each src/repo/ file that builds queries, or write `export type` when consumers need only its types.",
      },
      {
        safety: "care",
        text: "Export only the runtime client and the schema slices from a platform database package.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the consumers move. starship/io-imports still reports each consumer outside src/repo/.",
      },
    ],
    example: {
      finding:
        'packages/db/src/index.ts has `export * from "drizzle-orm"`, and packages/orders/src/orders.ts imports { eq } from "@acme/db"',
      fixed:
        'packages/db/src/index.ts exports DbClient, and packages/orders/src/repo/orders.ts imports { eq } from "drizzle-orm"',
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
