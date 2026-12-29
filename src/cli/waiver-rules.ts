import { Array, Function, Record, String } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import { DEADCODE_RULE_META } from "../deadcode/index.ts";
import { STARSHIP_PLUGIN_NAME, starshipPlugin } from "../lint/index.ts";
import type { Sunset } from "../sunset/index.ts";
import { sunsetPathMatcher } from "../sunset/index.ts";
import { sunsetsFileOf } from "./packs.ts";
import { declaredSunsets, isRetiredLintRule } from "./retired.ts";
import { STALE_OXLINT_RULE } from "./setup-meta.ts";

export const MARKDOWN_RULE = "starship/allowed-markdown";
export const CONTEXT_RULE = "starship/context";
export const TSCONFIG_EFFECT_RULE = "starship/tsconfig-effect-plugin";

const CHECK_STEP_WAIVE_RULES: ReadonlyArray<string> = [
  ...Record.keys(DEADCODE_RULE_META),
  STALE_OXLINT_RULE,
  MARKDOWN_RULE,
  TSCONFIG_EFFECT_RULE,
  CONTEXT_RULE,
];

const PLUGIN_PREFIX = `${STARSHIP_PLUGIN_NAME}/`;

const PLUGIN_RULES: ReadonlySet<string> = new Set(
  Array.map(Record.keys(starshipPlugin.rules), (name) => `${PLUGIN_PREFIX}${name}`),
);

export function isCheckStepWaiveRule(rule: string): boolean {
  return CHECK_STEP_WAIVE_RULES.includes(rule);
}

function isUnhonored(rule: string): boolean {
  return (
    String.startsWith(PLUGIN_PREFIX)(rule) &&
    !PLUGIN_RULES.has(rule) &&
    !isCheckStepWaiveRule(rule) &&
    !isRetiredLintRule(rule)
  );
}

type UnhonoredWaiver = { readonly file: string; readonly detail: string };

export const unhonoredWaivers: {
  (config: StarshipConfig): (root: string) => ReadonlyArray<UnhonoredWaiver>;
  (root: string, config: StarshipConfig): ReadonlyArray<UnhonoredWaiver>;
} = Function.dual(2, (root: string, config: StarshipConfig): ReadonlyArray<UnhonoredWaiver> => {
  const file = sunsetsFileOf(config);
  return file === undefined
    ? []
    : Array.flatMap(declaredSunsets(root, file), (entry) =>
        Array.flatMap(entry.waiveLint ?? [], ({ rule, path }) =>
          isUnhonored(rule)
            ? [
                {
                  file,
                  detail: `sunset ${entry.id} waiveLint for ${path} names ${rule}, which waiveLint cannot waive: it is no Oxlint rule of Starship, and the only check rules waiveLint covers are ${Array.join(CHECK_STEP_WAIVE_RULES, ", ")}`,
                },
              ]
            : [],
        ),
      );
});

type PathWaiver = {
  readonly matches: (path: string) => boolean;
  readonly sunset: string;
};

function normalized(path: string): string {
  return String.replace(
    /\/+$/,
    "",
  )(String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(path)));
}

export const pathWaivers: {
  (active: ReadonlyArray<Sunset>, rule: string): (root: string) => ReadonlyArray<PathWaiver>;
  (root: string, active: ReadonlyArray<Sunset>, rule: string): ReadonlyArray<PathWaiver>;
} = Function.dual(
  3,
  (root: string, active: ReadonlyArray<Sunset>, rule: string): ReadonlyArray<PathWaiver> =>
    Array.flatMap(active, (entry) =>
      Array.flatMap(entry.waiveLint ?? [], (waiver) => {
        if (waiver.rule !== rule) {
          return [];
        }
        const path = normalized(waiver.path);
        const matchers = [sunsetPathMatcher(root, path), sunsetPathMatcher(root, `${path}/**`)];
        return [
          {
            matches: (file) => Array.some(matchers, (matches) => matches(file)),
            sunset: entry.id,
          },
        ];
      }),
    ),
);
