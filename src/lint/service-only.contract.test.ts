import { Array, Order, Record } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import {
  CORE_ONLY,
  hitsFrom,
  lintTogether,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";

const BOUNDARY = "starship(boundary-imports)";

const DIRS = {
  "@acme/web": "apps/web",
  "@acme/worker": "apps/worker",
  "@acme/orders": "packages/orders",
  "@acme/stripe": "packages/stripe",
  "@acme/reporter": "packages/reporter",
  "@acme/runtime": "packages/runtime",
  "@acme/clock": "packages/clock",
  "@acme/model": "packages/model",
  "@acme/buttons": "packages/buttons",
  "@acme/kit": "tooling/kit",
};

const REPORT = 'export { report } from "@acme/reporter";\n';

const REJECTED = [
  "apps/web/src/page.ts",
  "packages/buttons/src/index.ts",
  "packages/clock/src/index.ts",
  "packages/model/src/index.ts",
  "packages/orders/src/index.ts",
  "packages/orders/src/orders.oracle.test.ts",
  "packages/stripe/src/index.ts",
];

const ACCEPTED = [
  "apps/web/src/server/api.ts",
  "apps/worker/src/index.ts",
  "packages/runtime/src/index.ts",
  "tooling/kit/src/index.ts",
];

afterAll(removeProjects);

const linted = lintTogether();

describe("boundary-imports with a serviceOnly platform package", () => {
  test(
    "rejects browser, domain, vendor, shared, ui library, and plain platform files, and names the serviceOnly rule and a way out",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@acme/web": {
              kind: "ui",
              ui: { serverPaths: ["src/server"], allowServer: ["@acme/reporter"] },
            },
            "@acme/worker": { kind: "service" },
            "@acme/orders": { kind: "domain" },
            "@acme/stripe": { kind: "vendor" },
            "@acme/reporter": { kind: "platform", platform: { serviceOnly: true } },
            "@acme/runtime": { kind: "platform", platform: { serviceOnly: true } },
            "@acme/clock": { kind: "platform" },
            "@acme/model": { kind: "shared" },
            "@acme/buttons": { kind: "ui", ui: { library: true } },
            "@acme/kit": { kind: "tooling" },
          }),
        ),
        files: {
          "package.json": ROOT("packages/*", "apps/*", "tooling/*"),
          "tsconfig.json": TSCONFIG,
          ...Record.fromEntries(
            Array.map(Record.toEntries(DIRS), ([name, dir]) => [`${dir}/package.json`, pkg(name)]),
          ),
          ...Record.fromEntries(
            Array.map([...REJECTED, ...ACCEPTED], (file): [string, string] => [file, REPORT]),
          ),
        },
      },
      (diags) => {
        expect(Array.sort(Record.keys(hitsFrom(diags, BOUNDARY)), Order.String)).toEqual(REJECTED);

        const domain = messageOf(diags, BOUNDARY, "packages/orders/src/index.ts");
        expect(domain).toStartWith(
          "@acme/orders (domain) must not use @acme/reporter (platform); it declares platform: { serviceOnly: true }, so only service packages, the ui.serverPaths of a ui package whose ui.allowServer lists it, other serviceOnly platform packages, and tooling use it [care] Return a typed failure or a value from @acme/orders (domain), and let the service that calls it retry, poll, or report with @acme/reporter (platform). Do not declare a port in @acme/orders (domain) that copies @acme/reporter (platform). (run `starship explain starship/kind-matrix`)",
        );
        expect(messageOf(diags, BOUNDARY, "packages/clock/src/index.ts")).toContain(
          "[care] Take what @acme/clock (platform) needs from @acme/reporter (platform) as a parameter or a Layer that the service provides, or declare platform: { serviceOnly: true } on @acme/clock (platform) too when only services use it. (run ",
        );
        expect(messageOf(diags, BOUNDARY, "apps/web/src/page.ts")).toStartWith(
          "@acme/web (ui) may use @acme/reporter (platform) only from its ui.serverPaths, and only when ui.allowServer lists it",
        );
      },
    ),
  );
});
