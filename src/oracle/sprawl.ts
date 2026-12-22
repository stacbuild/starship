import { basename, join, resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import { codeKey } from "./callee-graph.ts";
import { isOracleFile } from "./files.ts";
import { oracleMessage } from "./meta.ts";
import { nearestPackage } from "./package-files.ts";
import type { LocalLaw, OwnedLaw } from "./package-laws.ts";
import { lawsInProgram, nonBlankLines, siblingLaws } from "./package-laws.ts";
import { ownedCode } from "./redundant-laws.ts";
import type { RuleDefinition } from "./rule.ts";

const MAX_HARNESS_LAWS = 3;

const MAX_MODULE_LINES = 120;

const MAX_PAIR_CHARS = 700;

const POSITION_KEYS: ReadonlySet<string> = new Set(["start", "end", "loc", "range", "parent"]);

function ownsKey(owns: ReadonlyArray<string>): string | undefined {
  const codes = owns.flatMap((entry) => ownedCode(entry) ?? []);
  return codes.length === 0 || codes.length !== owns.length
    ? undefined
    : [...new Set(codes.map(codeKey))].toSorted((a, b) => a.localeCompare(b)).join("\n");
}

function fingerprint(node: AstNode): string {
  return JSON.stringify(node, (key, value: unknown) =>
    POSITION_KEYS.has(key) ? undefined : typeof value === "bigint" ? String(value) : value,
  );
}

function soleFile(law: OwnedLaw): string | undefined {
  const files = new Set(law.owns.map((entry) => ownedCode(entry)?.file));
  return files.size === 1 ? [...files][0] : undefined;
}

function groupsBy<A>(
  items: ReadonlyArray<A>,
  keyOf: (item: A) => string | undefined,
): ReadonlyArray<readonly [string, ReadonlyArray<A>]> {
  const groups = new Map<string, Array<A>>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== undefined) {
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
  }
  return [...groups].filter(([, group]) => group.length > 1);
}

function shortestPair(laws: ReadonlyArray<OwnedLaw>): number {
  const [first, second] = laws
    .flatMap((law) => law.statementLength ?? [])
    .toSorted((a, b) => a - b);
  return first === undefined || second === undefined ? Number.POSITIVE_INFINITY : first + second;
}

function byPlace(a: OwnedLaw, b: OwnedLaw): number {
  return a.path.localeCompare(b.path);
}

function lawList(laws: ReadonlyArray<OwnedLaw>): string {
  return laws.map((law) => `"${law.id}"`).join(", ");
}

const PAIR_REASON = (pair: number): string =>
  `its two shortest statements take ${pair} characters together, within the ${MAX_PAIR_CHARS} one readable law holds`;

function harnessSprawl(laws: ReadonlyArray<LocalLaw>): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const groups = groupsBy(laws, (law) => {
    const owns = ownsKey(law.owns);
    return owns === undefined || law.driver === undefined
      ? undefined
      : `${owns}\n${fingerprint(law.driver)}`;
  });
  for (const [, group] of groups) {
    const [target] = group;
    const pair = shortestPair(group);
    if (target === undefined || (group.length <= MAX_HARNESS_LAWS && pair > MAX_PAIR_CHARS)) {
      continue;
    }
    const reason =
      group.length > MAX_HARNESS_LAWS
        ? `more than ${MAX_HARNESS_LAWS} laws run one harness`
        : PAIR_REASON(pair);
    for (const law of group.slice(1)) {
      found.set(
        law.id,
        `Laws ${lawList(group)} in this file share one owns list and one driver, and ${reason}. Fold "${law.id}" into "${target.id}": write each promise as a bullet of one statement, and move its states, histories, and calibrations over.`,
      );
    }
  }
  return found;
}

function moduleSprawl(
  laws: ReadonlyArray<OwnedLaw>,
  packageDir: string,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const [file, group] of groupsBy(laws.toSorted(byPlace), soleFile)) {
    const [target] = group;
    const lines = nonBlankLines(join(packageDir, file));
    const pair = shortestPair(group);
    if (
      target === undefined ||
      lines === undefined ||
      lines > MAX_MODULE_LINES ||
      pair > MAX_PAIR_CHARS
    ) {
      continue;
    }
    for (const law of group.slice(1)) {
      found.set(
        law.id,
        `Laws ${lawList(group)} each own only ${file}, a module of ${lines} non-blank lines, and ${PAIR_REASON(pair)}. Fold "${law.id}" into "${target.id}", so one law states what the module promises.`,
      );
    }
  }
  return found;
}

export const noSiblingLawSprawl: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag laws one readable law could hold: laws of one file that share an owns list and a driver when there are more than 3 or the two shortest statements total at most 700 characters, and laws of one package that own only the same source file of at most 120 non-blank lines when the two shortest total at most 700 characters.",
    },
    schema: [],
  },
  create(context) {
    const filename = resolve(context.filename);
    const owner = isOracleFile(basename(filename)) ? nearestPackage(filename) : undefined;
    if (owner === undefined) {
      return {};
    }
    return {
      Program(node) {
        const local = lawsInProgram(filename, node);
        const harness = harnessSprawl(local);
        const module = moduleSprawl([...local, ...siblingLaws(owner.dir, filename)], owner.dir);
        for (const law of local) {
          const detail = harness.get(law.id) ?? module.get(law.id);
          if (detail !== undefined) {
            context.report({
              node: law.node,
              message: oracleMessage(detail, "oracle/no-sibling-law-sprawl"),
            });
          }
        }
      },
    };
  },
};
