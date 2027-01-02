import { Array, Record } from "effect";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Starship } from "../../core/index.ts";
import { toOxlintConfig } from "../config.ts";

const DOMAIN_RULES: ReadonlyArray<string> = [
  "starship-effect/domain-core-imports",
  "starship-effect/no-domain-mutable-state",
  "starship-effect/immutable-domain-signatures",
  "starship-effect/compose-domain-layers",
];

test("the domain core rules get the workspace scope from the effect pack and from a host's own rule level", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "starship-packs-")));
  try {
    mkdirSync(join(root, "packages/orders"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"private":true,"workspaces":["packages/*"]}');
    writeFileSync(join(root, "packages/orders/package.json"), '{"name":"@example/orders"}');
    const workspaces = { packages: { "@example/orders": { kind: "domain" } } } as const;
    const scope = {
      root,
      workspaces: [{ name: "@example/orders", dir: "packages/orders", kind: "domain" }],
    };
    const rules = Record.fromEntries(
      Array.map(DOMAIN_RULES, (rule): readonly [string, "warn"] => [rule, "warn"]),
    );
    const jsPlugins = [{ name: "starship-effect", specifier: "effect-plugin" }];
    const fromPack = toOxlintConfig(
      Starship.define({ workspaces, packs: [Starship.core(), Starship.effect()] }),
      { root, jsPlugins },
    );
    const fromHost = toOxlintConfig(
      Starship.define({ workspaces, packs: [Starship.core(), Starship.oxlint({ rules })] }),
      { root, jsPlugins },
    );
    for (const rule of DOMAIN_RULES) {
      expect(fromPack.rules?.[rule], rule).toEqual(["error", scope]);
      expect(fromHost.rules?.[rule], rule).toEqual(["warn", scope]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no-sibling-law-sprawl gets 50 characters less than maxStatementChars from the oracle pack", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "starship-packs-")));
  try {
    writeFileSync(join(root, "package.json"), '{"name":"@example/app","private":true}');
    for (const [options, maxCombinedChars] of [
      [{}, 1550],
      [{ maxStatementChars: 2000 }, 1950],
      [{ maxStatementChars: 750 }, 700],
    ] as const) {
      const { rules } = toOxlintConfig(
        Starship.define({
          workspaces: { packages: { "@example/app": { kind: "tooling" } } },
          packs: [Starship.core(), Starship.oracle(options)],
        }),
        { root, jsPlugins: [{ name: "oracle", specifier: "oracle-plugin" }] },
      );
      expect(rules?.["oracle/no-sibling-law-sprawl"]).toEqual([
        "error",
        expect.objectContaining({ maxCombinedChars }),
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
