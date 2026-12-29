import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Option, Record, Schema } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import { STARSHIP_CONFIG_FILE } from "../dag/index.ts";
import type { Sunset } from "../sunset/index.ts";
import { SunsetsFile } from "../sunset/index.ts";
import { sunsetsFileOf } from "./packs.ts";

type RetiredRuleUse = {
  readonly file: string;
  readonly detail: string;
};

type RetiredRule = {
  readonly id: string;
  readonly moved: string;
};

const RETIRED_LINT_RULES: ReadonlyArray<RetiredRule> = [
  {
    id: "starship/no-em-dash",
    moved:
      "em-dashes moved to the prose check step, so drop the entry and exclude whole content trees with Starship.prose({ exclude })",
  },
];

function uses(
  file: string,
  where: string,
  names: ReadonlyArray<string>,
): ReadonlyArray<RetiredRuleUse> {
  return Array.flatMap(RETIRED_LINT_RULES, (rule) =>
    names.includes(rule.id)
      ? [{ file, detail: `${where} names the retired lint rule ${rule.id}; ${rule.moved}` }]
      : [],
  );
}

const decodeSunsets = Schema.decodeUnknownOption(SunsetsFile);

export const declaredSunsets: {
  (file: string): (root: string) => ReadonlyArray<Sunset>;
  (root: string, file: string): ReadonlyArray<Sunset>;
} = Function.dual(2, (root: string, file: string): ReadonlyArray<Sunset> => {
  try {
    return Option.getOrElse(
      decodeSunsets(Bun.YAML.parse(readFileSync(join(root, file), "utf8"))),
      () => [],
    );
  } catch {
    return [];
  }
});

function sunsetUses(root: string, file: string): ReadonlyArray<RetiredRuleUse> {
  return Array.flatMap(declaredSunsets(root, file), (entry) =>
    Array.flatMap(entry.waiveLint ?? [], (waiver) =>
      uses(file, `sunset ${entry.id} waiveLint for ${waiver.path}`, [waiver.rule]),
    ),
  );
}

export const retiredLintRuleUses: {
  (config: StarshipConfig): (root: string) => ReadonlyArray<RetiredRuleUse>;
  (root: string, config: StarshipConfig): ReadonlyArray<RetiredRuleUse>;
} = Function.dual(2, (root: string, config: StarshipConfig): ReadonlyArray<RetiredRuleUse> => {
  const oxlint = Option.getOrUndefined(
    Array.findFirst(config.packs, (pack) => pack.pack === "oxlint"),
  );
  const sunsets = sunsetsFileOf(config);
  return [
    ...uses(STARSHIP_CONFIG_FILE, "Starship.oxlint({ rules })", Record.keys(oxlint?.rules ?? {})),
    ...Array.flatMap(oxlint?.overrides ?? [], (override, index) =>
      uses(
        STARSHIP_CONFIG_FILE,
        `Starship.oxlint({ overrides }) entry ${index}`,
        Record.keys(override.rules ?? {}),
      ),
    ),
    ...(sunsets === undefined ? [] : sunsetUses(root, sunsets)),
  ];
});

export function isRetiredLintRule(rule: string): boolean {
  return Array.some(RETIRED_LINT_RULES, ({ id }) => id === rule);
}
