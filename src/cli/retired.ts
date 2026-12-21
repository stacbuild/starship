import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";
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
  return RETIRED_LINT_RULES.flatMap((rule) =>
    names.includes(rule.id)
      ? [{ file, detail: `${where} names the retired lint rule ${rule.id}; ${rule.moved}` }]
      : [],
  );
}

const decodeSunsets = Schema.decodeUnknownOption(SunsetsFile);

function declaredSunsets(root: string, file: string): ReadonlyArray<Sunset> {
  try {
    return Option.getOrElse(
      decodeSunsets(Bun.YAML.parse(readFileSync(join(root, file), "utf8"))),
      () => [],
    );
  } catch {
    return [];
  }
}

function sunsetUses(root: string, file: string): ReadonlyArray<RetiredRuleUse> {
  return declaredSunsets(root, file).flatMap((entry) =>
    (entry.waiveLint ?? []).flatMap((waiver) =>
      uses(file, `sunset ${entry.id} waiveLint for ${waiver.path}`, [waiver.rule]),
    ),
  );
}

export function retiredLintRuleUses(
  root: string,
  config: StarshipConfig,
): ReadonlyArray<RetiredRuleUse> {
  const oxlint = config.packs.find((pack) => pack.pack === "oxlint");
  const sunsets = sunsetsFileOf(config);
  return [
    ...uses(STARSHIP_CONFIG_FILE, "Starship.oxlint({ rules })", Object.keys(oxlint?.rules ?? {})),
    ...(oxlint?.overrides ?? []).flatMap((override, index) =>
      uses(
        STARSHIP_CONFIG_FILE,
        `Starship.oxlint({ overrides }) entry ${index}`,
        Object.keys(override.rules ?? {}),
      ),
    ),
    ...(sunsets === undefined ? [] : sunsetUses(root, sunsets)),
  ];
}
