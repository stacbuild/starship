import { Array, Function, Record, String } from "effect";
import { basename, dirname } from "node:path";
import type { StarshipConfig } from "../core/index.ts";
import { DEADCODE_RULE_META } from "../deadcode/index.ts";
import { STARSHIP_PLUGIN_NAME, starshipPlugin } from "../lint/index.ts";
import type { Sunset } from "../sunset/index.ts";
import { isBroadPath, sunsetPathMatcher } from "../sunset/index.ts";
import { sunsetsFileOf } from "./packs.ts";
import { declaredSunsets, isRetiredLintRule } from "./retired.ts";
import { STALE_OXLINT_RULE } from "./setup-meta.ts";

export const MARKDOWN_RULE = "starship/allowed-markdown";
export const CONTEXT_RULE = "starship/context";
export const TSCONFIG_EFFECT_RULE = "starship/tsconfig-effect-plugin";
const ORACLE_TEST_RULE = "oracle/require-oracle-tests";
const GLOSSARY_FILE = "GLOSSARY.md";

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

type RejectedWaiver = { readonly file: string; readonly detail: string };

export const unhonoredWaivers: {
  (config: StarshipConfig): (root: string) => ReadonlyArray<RejectedWaiver>;
  (root: string, config: StarshipConfig): ReadonlyArray<RejectedWaiver>;
} = Function.dual(2, (root: string, config: StarshipConfig): ReadonlyArray<RejectedWaiver> => {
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

export const broadOracleTestWaivers: {
  (config: StarshipConfig): (root: string) => ReadonlyArray<RejectedWaiver>;
  (root: string, config: StarshipConfig): ReadonlyArray<RejectedWaiver>;
} = Function.dual(2, (root: string, config: StarshipConfig): ReadonlyArray<RejectedWaiver> => {
  const file = sunsetsFileOf(config);
  return file === undefined
    ? []
    : Array.flatMap(declaredSunsets(root, file), (entry) =>
        Array.flatMap(entry.waiveLint ?? [], ({ rule, path }) =>
          rule === ORACLE_TEST_RULE && isBroadPath(root, path)
            ? [
                {
                  file,
                  detail: `sunset ${entry.id} waiveLint for ${path} covers more than one file: ${ORACLE_TEST_RULE} waivers must list explicit file paths (not directories or globs) so newly created tests cannot hide under a legacy waiver.`,
                },
              ]
            : [],
        ),
      );
});

type RuleWaiver = { readonly rule: string; readonly path: string };

type WaivedFile = { readonly rule: string; readonly file: string };

export const coversAdded: {
  (
    added: () => ReadonlySet<string>,
  ): (waivers: ReadonlyArray<RuleWaiver>) => (finding: WaivedFile) => boolean;
  (
    waivers: ReadonlyArray<RuleWaiver>,
    added: () => ReadonlySet<string>,
  ): (finding: WaivedFile) => boolean;
} = Function.dual(
  2,
  (waivers: ReadonlyArray<RuleWaiver>, added: () => ReadonlySet<string>) =>
    ({ rule, file }: WaivedFile): boolean =>
      !added().has(file) ||
      Array.some(waivers, (waiver) => waiver.rule === rule && waiver.path === file),
);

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

function isExactFile(rule: string, path: string, file: string): boolean {
  return path === file && (rule !== CONTEXT_RULE || basename(file) === GLOSSARY_FILE);
}

function manifestOf(path: string): string {
  return `${basename(path) === GLOSSARY_FILE ? dirname(path) : path}/package.json`;
}

export const pathWaivers: {
  (
    active: ReadonlyArray<Sunset>,
    rule: string,
    added: () => ReadonlySet<string>,
  ): (root: string) => ReadonlyArray<PathWaiver>;
  (
    root: string,
    active: ReadonlyArray<Sunset>,
    rule: string,
    added: () => ReadonlySet<string>,
  ): ReadonlyArray<PathWaiver>;
} = Function.dual(
  4,
  (
    root: string,
    active: ReadonlyArray<Sunset>,
    rule: string,
    added: () => ReadonlySet<string>,
  ): ReadonlyArray<PathWaiver> => {
    const isAdded = (file: string): boolean =>
      added().has(file) || (rule === CONTEXT_RULE && added().has(manifestOf(file)));
    return Array.flatMap(active, (entry) =>
      Array.flatMap(entry.waiveLint ?? [], (waiver) => {
        if (waiver.rule !== rule) {
          return [];
        }
        const path = normalized(waiver.path);
        const matchers = [sunsetPathMatcher(root, path), sunsetPathMatcher(root, `${path}/**`)];
        return [
          {
            matches: (file) =>
              Array.some(matchers, (matches) => matches(file)) &&
              (isExactFile(rule, path, file) || !isAdded(file)),
            sunset: entry.id,
          },
        ];
      }),
    );
  },
);
