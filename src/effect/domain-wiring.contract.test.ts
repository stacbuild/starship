import { Array, String } from "effect";
import { describe, expect, test } from "bun:test";
import { lintSource } from "./domain-core.testkit.ts";

const layers = (rule: string, file: string, lines: ReadonlyArray<string>): number =>
  lintSource({
    rule,
    file,
    source: Array.join(lines, "\n"),
    deterministicKinds: ["domain", "shared", "vendor"],
  }).length;

const RAW = [
  'export { OrdersRepoLive } from "./repo/orders.ts";',
  'export { RefundsRepoLive } from "./repo/refunds.ts";',
  'export { TaxesRepoLive } from "./repo/taxes.ts";',
];

const RAW_IMPORTS = Array.map(RAW, String.replace("export", "import"));

const indexCount = (lines: ReadonlyArray<string>, file = "packages/orders/src/index.ts"): number =>
  layers("compose-domain-layers", file, lines);

describe("no-service-constructor-imports in wiring files", () => {
  const RULE = "no-service-constructor-imports";

  const OWN_LAYERS = [
    'import { OrdersRepoLive } from "./repo/orders.ts";',
    'import { StripeLive } from "./http/stripe.live.ts";',
    'import { OrdersLive } from "./live.ts";',
    'import { OrdersLive as Test } from "./live/orders.ts";',
  ];

  test("lets src/index.* and src/live.* of domain and vendor packages import their own Layers", () => {
    for (const dir of ["packages/orders", "packages/stripe"]) {
      for (const file of ["index.ts", "index.tsx", "live.ts"]) {
        expect(layers(RULE, `${dir}/src/${file}`, OWN_LAYERS), `${dir} ${file}`).toBe(0);
      }
    }
  });

  test("keeps every other file, kind, and source banned", () => {
    for (const file of [
      "packages/orders/src/price.ts",
      "packages/orders/src/sub/index.ts",
      "packages/orders/src/sub/live.ts",
      "packages/orders/src/index.oracle.test.ts",
      "packages/orders/src/live.oracle.test.ts",
      "packages/orders/src/price.oracle.test.ts",
      "packages/model/src/index.ts",
      "packages/model/src/live.ts",
    ]) {
      expect(layers(RULE, file, OWN_LAYERS), file).toBe(4);
    }
    for (const source of [
      'import { DatabaseLive } from "@example/db/runtime";',
      'import { OrdersLive } from "./orders.ts";',
      'import { OrdersLive } from "../repo/orders.ts";',
      'import { OrdersLive } from "./repo/../orders.ts";',
      'import { Orders } from "./orders.live.ts";',
    ]) {
      expect(layers(RULE, "packages/orders/src/live.ts", [source]), source).toBe(1);
    }
  });

  test("keeps `new` on a service banned in wiring files", () => {
    for (const file of ["packages/orders/src/index.ts", "packages/orders/src/live.ts"]) {
      expect(
        layers(RULE, file, [
          'class Orders extends Context.Service<Orders, Shape>()("Orders") {}',
          "export const orders = new Orders();",
        ]),
        file,
      ).toBe(1);
    }
  });
});

describe("compose-domain-layers", () => {
  test("flags three raw repository Layers, however the index re-exports them", () => {
    expect(indexCount(RAW)).toBe(1);
    expect(
      indexCount([...RAW_IMPORTS, "export { OrdersRepoLive, RefundsRepoLive, TaxesRepoLive };"]),
    ).toBe(1);
    expect(
      indexCount([
        'export { OrdersRepoLive, RefundsRepoLive } from "./repo/orders.ts";',
        'import { TaxesRepoLive } from "./repo/taxes.ts";',
        "export const TaxesLive = TaxesRepoLive;",
      ]),
    ).toBe(1);
    expect(
      indexCount([
        'export { layer as OrdersLive } from "./repo/orders.ts";',
        'export { layer as RefundsLive } from "./repo/refunds.ts";',
        'export { layer as TaxesLive } from "./repo/taxes.ts";',
      ]),
    ).toBe(1);
    expect(indexCount(RAW, "packages/orders/src/index.tsx")).toBe(1);
  });

  test("names every raw Layer and asks for one composed Layer", () => {
    const [message = ""] = lintSource({
      rule: "compose-domain-layers",
      file: "packages/orders/src/index.ts",
      source: Array.join(RAW, "\n"),
    });
    expect(message).toContain(
      "@example/orders (domain) exports 3 repository Layers one by one: `OrdersRepoLive`, `RefundsRepoLive`, `TaxesRepoLive`.",
    );
    expect(message).toContain("Layer.mergeAll(OrdersRepoLive, RefundsRepoLive, ...)");
  });

  test("allows one or two raw Layers, alone or beside a composed Layer", () => {
    const facade = 'export { OrdersReposLive } from "./live.ts";';
    expect(indexCount(RAW.slice(0, 1))).toBe(0);
    expect(indexCount(RAW.slice(0, 2))).toBe(0);
    expect(indexCount([facade])).toBe(0);
    expect(indexCount([facade, ...RAW.slice(0, 2)])).toBe(0);
    expect(
      indexCount([
        ...RAW_IMPORTS,
        "export const OrdersReposLive = Layer.mergeAll(OrdersRepoLive, RefundsRepoLive, TaxesRepoLive);",
        "export { OrdersRepoLive, RefundsRepoLive };",
      ]),
    ).toBe(0);
  });

  test("accepts a composed Layer from src/live.* or built in the index, and nothing less", () => {
    for (const facade of [
      ['export { OrdersReposLive } from "./live.ts";'],
      ['import { OrdersReposLive } from "./live.ts";', "export { OrdersReposLive };"],
      ['export * from "./live.ts";'],
      [
        ...RAW_IMPORTS,
        "const repos = Layer.mergeAll(OrdersRepoLive, RefundsRepoLive, TaxesRepoLive);",
        "export { repos as OrdersReposLive };",
      ],
      [
        ...RAW_IMPORTS,
        "const repos = [OrdersRepoLive, RefundsRepoLive] as const;",
        "export const OrdersReposLive = Layer.mergeAll(...repos);",
      ],
      [
        ...RAW_IMPORTS,
        "export const OrdersLive = OrdersRepoLive.pipe(Layer.provideMerge(RefundsRepoLive));",
      ],
    ]) {
      expect(indexCount([...RAW, ...facade]), Array.join(facade, " ")).toBe(0);
    }
    for (const other of [
      ['export { Orders } from "./live.ts";'],
      ['export type { OrdersReposLive } from "./live.ts";'],
      ["export const ClockLive = Layer.mergeAll(clock, random);"],
      [...RAW_IMPORTS, "const ReposLive = Layer.mergeAll(OrdersRepoLive, TaxesRepoLive);"],
      [...RAW_IMPORTS, "export const all = Layer.mergeAll(OrdersRepoLive, TaxesRepoLive);"],
    ]) {
      expect(indexCount([...RAW, ...other]), Array.join(other, " ")).toBe(1);
    }
  });

  test("ignores types, other names, other sources, other files, and other kinds", () => {
    expect(
      indexCount([
        'export { ordersTable, ordersRepo } from "./repo/orders.ts";',
        'export { refundsRepo } from "./repo/refunds.ts";',
        'export type { OrdersLive, RefundsLive, TaxesLive } from "./repo/types.ts";',
        'export { ALive, BLive, CLive } from "./http/clients.ts";',
      ]),
    ).toBe(0);
    for (const file of [
      "packages/orders/src/live.ts",
      "packages/orders/src/price.ts",
      "packages/orders/src/sub/index.ts",
      "packages/orders/src/index.contract.test.ts",
      "packages/stripe/src/index.ts",
      "packages/model/src/index.ts",
      "apps/api/src/index.ts",
    ]) {
      expect(indexCount(RAW, file), file).toBe(0);
    }
  });
});
