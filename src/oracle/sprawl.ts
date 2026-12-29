import { basename, join, resolve } from "node:path";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import type { AstNode } from "./ast.ts";
import { isRecord } from "./ast.ts";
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

const DEFAULT_MAX_PAIR_CHARS = 700;

const POSITION_KEYS: ReadonlySet<string> = new Set(["start", "end", "loc", "range", "parent"]);

const SprawlOptions = Schema.Struct({
  maxCombinedChars: Schema.optionalKey(Schema.Int),
});

const decodeOptions = Schema.decodeUnknownOption(SprawlOptions);

function ownsKey(owns: ReadonlyArray<string>): string | undefined {
  const codes = Array.flatMap(owns, (entry) => {
    const code = ownedCode(entry);
    return code === undefined ? [] : [code];
  });
  return codes.length === 0 || codes.length !== owns.length
    ? undefined
    : Array.join(
        Array.sort(
          [...new Set(Array.map(codes, codeKey))],
          Order.make<string>((a, b) => String.localeCompare(b)(a)),
        ),
        "\n",
      );
}

function stripPositions(value: unknown): Schema.Json {
  if (typeof value === "bigint") {
    return globalThis.String(value);
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    return Array.map(items, stripPositions);
  }
  if (isRecord(value)) {
    return Record.fromEntries(
      Array.flatMap(Record.toEntries(value), ([key, entry]) =>
        POSITION_KEYS.has(key) || entry === undefined
          ? []
          : [[key, stripPositions(entry)] as const],
      ),
    );
  }
  return null;
}

function fingerprint(node: AstNode): string {
  return Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(stripPositions(node)),
  );
}

function soleFile(law: OwnedLaw): string | undefined {
  const files = new Set(Array.map(law.owns, (entry) => ownedCode(entry)?.file));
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
  return Array.filter([...groups], ([, group]) => group.length > 1);
}

function shortestTwo<A extends OwnedLaw>(
  laws: ReadonlyArray<A>,
): readonly [A, A, number] | undefined {
  const sized = Array.sort(
    Array.flatMap(laws, (law) =>
      law.statementLength === undefined ? [] : [{ law, length: law.statementLength }],
    ),
    Order.make<{ readonly law: A; readonly length: number }>((a, b) => {
      const diff = a.length - b.length;
      if (diff !== 0) {
        return diff < 0 ? -1 : 1;
      }
      const byPath = String.localeCompare(b.law.path)(a.law.path);
      return byPath !== 0 ? byPath : String.localeCompare(b.law.id)(a.law.id);
    }),
  );
  const [first, second] = sized;
  if (first === undefined || second === undefined) {
    return undefined;
  }
  const total = first.length + second.length;
  return first.length < second.length
    ? [first.law, second.law, total]
    : [second.law, first.law, total];
}

const byPlaceOrder: Order.Order<OwnedLaw> = Order.make((a, b) =>
  String.localeCompare(b.path)(a.path),
);

function lawList(laws: ReadonlyArray<OwnedLaw>): string {
  return Array.join(
    Array.map(laws, (law) => `"${law.id}"`),
    ", ",
  );
}

function lawKey(law: Pick<OwnedLaw, "path" | "id">): string {
  return `${law.path}#${law.id}`;
}

const PAIR_REASON = (pair: number, maxPairChars: number): string =>
  `its two shortest statements take ${pair} characters together, within the ${maxPairChars} one readable law holds`;

function harnessSprawl(
  laws: ReadonlyArray<LocalLaw>,
  maxPairChars: number,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const groups = groupsBy(laws, (law) => {
    const owns = ownsKey(law.owns);
    return owns === undefined || law.driver === undefined
      ? undefined
      : `${owns}\n${fingerprint(law.driver)}`;
  });
  for (const [, group] of groups) {
    const [target] = group;
    if (target === undefined) {
      continue;
    }
    if (group.length > MAX_HARNESS_LAWS) {
      const reason = `more than ${MAX_HARNESS_LAWS} laws run one harness`;
      const allSized = Array.every(group, (law) => law.statementLength !== undefined);
      const totalChars = Array.reduce(group, 0, (sum, law) => sum + (law.statementLength ?? 0));
      const fitsOne = allSized && totalChars <= maxPairChars;
      for (const law of group.slice(1)) {
        const advice = fitsOne
          ? `Fold "${law.id}" into "${target.id}": write each promise as a bullet of one statement, and move its states, histories, and calibrations over.`
          : `Give distinct workflows their own driver or owns list, or fold the shortest laws so each combined statement stays within ${maxPairChars} characters.`;
        found.set(
          lawKey(law),
          `Laws ${lawList(group)} in this file share one owns list and one driver, and ${reason}. ${advice}`,
        );
      }
      continue;
    }
    const pair = shortestTwo(group);
    if (pair === undefined || pair[2] > maxPairChars) {
      continue;
    }
    const [fold, keep, total] = pair;
    found.set(
      lawKey(fold),
      `Laws ${lawList(group)} in this file share one owns list and one driver, and ${PAIR_REASON(total, maxPairChars)}. Fold "${fold.id}" into "${keep.id}": write each promise as a bullet of one statement, and move its states, histories, and calibrations over.`,
    );
  }
  return found;
}

function moduleSprawl(
  laws: ReadonlyArray<OwnedLaw>,
  packageDir: string,
  maxPairChars: number,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const [file, group] of groupsBy(Array.sort(laws, byPlaceOrder), soleFile)) {
    const lines = nonBlankLines(join(packageDir, file));
    const pair = shortestTwo(group);
    if (
      lines === undefined ||
      lines > MAX_MODULE_LINES ||
      pair === undefined ||
      pair[2] > maxPairChars
    ) {
      continue;
    }
    const [fold, keep, total] = pair;
    found.set(
      lawKey(fold),
      `Laws ${lawList(group)} each own only ${file}, a module of ${lines} non-blank lines, and ${PAIR_REASON(total, maxPairChars)}. Fold "${fold.id}" into "${keep.id}", so one law states what the module promises.`,
    );
  }
  return found;
}

export const noSiblingLawSprawl: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag laws one readable law could hold: laws of one file that share an owns list and a driver when there are more than 3 or the two shortest statements total at most maxCombinedChars (700 by default), and laws of one package that own only the same source file of at most 120 non-blank lines when the two shortest total at most maxCombinedChars.",
    },
    schema: [
      {
        type: "object",
        properties: {
          maxCombinedChars: { type: "integer", minimum: 0 },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const filename = resolve(context.filename);
    const owner = isOracleFile(basename(filename)) ? nearestPackage(filename) : undefined;
    if (owner === undefined) {
      return {};
    }
    const option = Option.getOrUndefined(decodeOptions(context.options?.[0]));
    const maxPairChars = Math.max(0, option?.maxCombinedChars ?? DEFAULT_MAX_PAIR_CHARS);
    return {
      Program(node) {
        const local = lawsInProgram(filename, node);
        const harness = harnessSprawl(local, maxPairChars);
        const module = moduleSprawl(
          [...local, ...siblingLaws(owner.dir, filename)],
          owner.dir,
          maxPairChars,
        );
        for (const law of local) {
          const key = lawKey(law);
          const detail = harness.get(key) ?? module.get(key);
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
