import { Array, Function } from "effect";
import type { FrameworkException, StarshipKind } from "../../core/index.ts";
import type { RuleEntry, RuleOptionValue } from "../oxlint-types.ts";
import type { RuleScope } from "../rule-entries.ts";
import { definedFields, selectorOption } from "../rule-entries.ts";
import { UI_FRAMEWORK_PACKAGES } from "../rules/ui-frameworks.ts";
import type { ExternalImportBan } from "./packs.ts";

const FRAMEWORK_FREE_KINDS: ReadonlyArray<StarshipKind> = [
  "domain",
  "vendor",
  "platform",
  "shared",
];

const HTTP_FRAMEWORK_PACKAGES: ReadonlyArray<string> = [
  "hono",
  "@hono/*",
  "express",
  "fastify",
  "@fastify/*",
  "koa",
  "@koa/*",
  "@hapi/hapi",
  "@nestjs/*",
  "elysia",
  "@elysiajs/*",
  "h3",
  "nitro",
  "nitropack",
  "polka",
  "restify",
  "itty-router",
  "@trpc/server",
  "inngest",
  "@inngest/*",
];

const FRAMEWORK_WHY =
  "domain, vendor, platform, and shared packages stay free of UI and HTTP server frameworks, and service and ui packages own them";

const frameworkBan = (exceptions: ReadonlyArray<FrameworkException>): RuleOptionValue => ({
  packages: [...UI_FRAMEWORK_PACKAGES, ...HTTP_FRAMEWORK_PACKAGES],
  from: [{ kind: [...FRAMEWORK_FREE_KINDS] }],
  why: FRAMEWORK_WHY,
  except: Array.map(exceptions, ({ packages, from }) => ({
    packages: [...packages],
    from: [selectorOption(from)],
  })),
});

export const externalImportsRule: {
  (
    exceptions: ReadonlyArray<FrameworkException>,
    scope: RuleScope,
  ): (bans: ReadonlyArray<ExternalImportBan>) => RuleEntry;
  (
    bans: ReadonlyArray<ExternalImportBan>,
    exceptions: ReadonlyArray<FrameworkException>,
    scope: RuleScope,
  ): RuleEntry;
} = Function.dual(
  3,
  (
    bans: ReadonlyArray<ExternalImportBan>,
    exceptions: ReadonlyArray<FrameworkException>,
    scope: RuleScope,
  ): RuleEntry => [
    "error",
    {
      ...scope,
      bans: [
        ...Array.map(bans, (ban) =>
          definedFields({
            packages: [...ban.packages],
            from: [selectorOption(ban.from)],
            allowTests: ban.allowTests,
            why: ban.why,
          }),
        ),
        frameworkBan(exceptions),
      ],
    },
  ],
);
