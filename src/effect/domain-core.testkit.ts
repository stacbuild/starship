import { Array, Record } from "effect";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { effectPlugin } from "./index.ts";
import type { AstNode } from "./plugin.ts";

const ROOT = "/repo";

const WORKSPACES = [
  { name: "@example/orders", dir: "packages/orders", kind: "domain" },
  { name: "@example/model", dir: "packages/model", kind: "shared" },
  { name: "@example/stripe", dir: "packages/stripe", kind: "vendor" },
  { name: "@example/db", dir: "packages/db", kind: "platform" },
  { name: "@example/api", dir: "apps/api", kind: "service" },
  { name: "@example/tools", dir: "tooling/tools", kind: "tooling" },
];

const CORE_FILE = "packages/orders/src/price.ts";

export const OUTSIDE_CORE: ReadonlyArray<string> = [
  "packages/orders/src/repo/orders.ts",
  "packages/orders/src/http/client.ts",
  "packages/orders/src/index.ts",
  "packages/orders/src/live.ts",
  "packages/orders/src/price.contract.test.ts",
  "packages/orders/src/price.oracle.test.ts",
  "packages/orders/src/price.spec.ts",
  "packages/orders/src/price.testkit.ts",
  "packages/orders/drizzle.config.ts",
  "packages/model/src/price.ts",
  "packages/stripe/src/price.ts",
  "packages/db/src/price.ts",
  "apps/api/src/price.ts",
  "tooling/tools/src/price.ts",
];

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  const fields: Readonly<Record<string, unknown>> = node;
  for (const value of Record.values(fields)) {
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value];
    for (const child of Array.filter(items, isNode)) {
      walk(child, visit);
    }
  }
}

type LintedSource = {
  readonly rule: string;
  readonly source: string;
  readonly file?: string;
  readonly deterministicKinds?: ReadonlyArray<string>;
};

export function lintSource({
  rule,
  source,
  file = CORE_FILE,
  deterministicKinds = ["domain", "shared"],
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
      options: [{ root: ROOT, workspaces: WORKSPACES, deterministicKinds }],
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
};

export function miscounted({ rule, count, sources }: ExpectedCount): ReadonlyArray<string> {
  return Array.flatMap(sources, (source) => {
    const found = lintSource({ rule, source }).length;
    return found === count ? [] : [`${found} finding(s): ${source}`];
  });
}
