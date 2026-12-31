import { Array, Record } from "effect";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { effectPlugin } from "./index.ts";
import type { AstNode } from "./plugin.ts";

const ROOT = "/repo";

const WORKSPACES = [
  { name: "@example/orders", dir: "packages/orders", kind: "domain" },
  { name: "@example/model", dir: "packages/model", kind: "shared" },
  { name: "@example/wire", dir: "packages/wire", kind: "shared" },
  { name: "@example/stripe", dir: "packages/stripe", kind: "vendor" },
  { name: "@example/sellers", dir: "packages/sellers", kind: "vendor", vendorParsers: true },
  { name: "@example/db", dir: "packages/db", kind: "platform" },
  { name: "@example/api", dir: "apps/api", kind: "service" },
  { name: "@example/web", dir: "apps/web", kind: "ui" },
  { name: "@example/tools", dir: "tooling/tools", kind: "tooling" },
];

const CORE_FILE = "packages/orders/src/price.ts";

export const PURE_CORE: ReadonlyArray<readonly [file: string, subject: string]> = [
  [CORE_FILE, "The domain core of @example/orders (domain)"],
  ["packages/orders/src/index.ts", "The domain core of @example/orders (domain)"],
  ["packages/orders/src/index.tsx", "The domain core of @example/orders (domain)"],
  ["packages/orders/src/sub/index.ts", "The domain core of @example/orders (domain)"],
  ["packages/model/src/price.ts", "@example/model (shared)"],
  ["packages/model/src/index.ts", "@example/model (shared)"],
  ["packages/model/src/live.ts", "@example/model (shared)"],
  ["packages/model/src/repo/price.ts", "@example/model (shared)"],
  ["packages/model/src/http/price.ts", "@example/model (shared)"],
];

export const VENDOR_PARSERS: ReadonlyArray<readonly [file: string, subject: string]> = [
  ["packages/sellers/src/parsers/price.ts", "src/parsers/** of @example/sellers (vendor)"],
  ["packages/sellers/src/parsers/shopify/index.ts", "src/parsers/** of @example/sellers (vendor)"],
];

export const DOMAIN_LIVE: readonly [file: string, subject: string] = [
  "packages/orders/src/live.ts",
  "The domain core of @example/orders (domain)",
];

export const OUTSIDE_CORE: ReadonlyArray<string> = [
  "packages/orders/src/repo/orders.ts",
  "packages/orders/src/http/client.ts",
  "packages/orders/src/price.contract.test.ts",
  "packages/orders/src/price.oracle.test.ts",
  "packages/orders/src/price.spec.ts",
  "packages/orders/src/price.testkit.ts",
  "packages/orders/drizzle.config.ts",
  "packages/model/src/price.contract.test.ts",
  "packages/model/src/price.spec.ts",
  "packages/model/src/price.testkit.ts",
  "packages/model/tsdown.config.ts",
  "packages/stripe/src/price.ts",
  "packages/stripe/src/parsers/price.ts",
  "packages/sellers/src/price.ts",
  "packages/sellers/src/index.ts",
  "packages/sellers/src/_shared/price.ts",
  "packages/sellers/src/parsersx/price.ts",
  "packages/sellers/src/http/parsers/price.ts",
  "packages/sellers/src/parsers/shopify/shopify.contract.test.ts",
  "packages/sellers/src/parsers/shopify/page.testkit.ts",
  "packages/db/src/price.ts",
  "apps/api/src/price.ts",
  "apps/web/src/price.ts",
  "tooling/tools/src/price.ts",
];

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  const { parent: _, ...fields }: Readonly<Record<string, unknown>> = node;
  for (const value of Record.values(fields)) {
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value];
    for (const child of Array.filter(items, isNode)) {
      walk(Object.assign(child, { parent: node }), visit);
    }
  }
}

type LintedSource = {
  readonly rule: string;
  readonly source: string;
  readonly file?: string;
  readonly deterministicKinds?: ReadonlyArray<string>;
  readonly wire?: string;
};

export function lintSource({
  rule,
  source,
  file = CORE_FILE,
  deterministicKinds = ["domain", "shared"],
  wire,
}: LintedSource): ReadonlyArray<string> {
  const parsed = parseSync(file, source, { preserveParens: false });
  const program: unknown = parsed.program;
  if (parsed.errors.length > 0 || !isNode(program)) {
    return [`does not parse: ${source}`];
  }
  const messages: Array<string> = [];
  const listeners =
    effectPlugin.rules[rule]?.create({
      filename: join(ROOT, file),
      options: [
        {
          root: ROOT,
          workspaces: Array.map(WORKSPACES, (workspace) =>
            workspace.name === wire ? { ...workspace, wire: true } : workspace,
          ),
          deterministicKinds,
        },
      ],
      report: ({ message }) => {
        messages.push(message);
      },
    }) ?? {};
  walk(program, (node) => listeners[node.type]?.(node));
  return messages;
}

type ExpectedCount = {
  readonly rule: string;
  readonly count: number;
  readonly sources: ReadonlyArray<string>;
  readonly file?: string;
  readonly wire?: string;
};

export function miscounted({ sources, count, ...linted }: ExpectedCount): ReadonlyArray<string> {
  return Array.flatMap(sources, (source) => {
    const found = lintSource({ ...linted, source }).length;
    return found === count ? [] : [`${found} finding(s): ${source}`];
  });
}
