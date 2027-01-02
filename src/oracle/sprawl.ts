import { basename, resolve } from "node:path";
import { Array, Function, Option, Order, Record, Result, Schema, String } from "effect";
import { DEFAULT_MAX_STATEMENT_CHARS } from "../core/index.ts";
import type { AstNode } from "./ast.ts";
import { isRecord } from "./ast.ts";
import { codeKey } from "./callee-graph.ts";
import { isOracleFile } from "./files.ts";
import { oracleMessage } from "./meta.ts";
import { nearestPackage } from "./package-files.ts";
import type { LocalLaw } from "./package-laws.ts";
import { lawsInProgram, siblingLaws } from "./package-laws.ts";
import type { FeatureOwnedLaw } from "./package-sprawl.ts";
import {
  byFeature,
  CONSOLIDATE,
  MAX_MICRO_LAWS,
  MAX_MICRO_LINES,
  MAX_MODULE_LINES,
  MAX_SYMBOL_LAWS,
  lawKey,
  packageSprawl,
} from "./package-sprawl.ts";
import { ownedCode } from "./redundant-laws.ts";
import type { RuleDefinition } from "./rule.ts";
import { OracleWorkspace, WORKSPACES_SCHEMA, owningWorkspace, rootRelative } from "./workspaces.ts";

const MAX_HARNESS_LAWS = 3;

const DEFAULT_MAX_PAIR_CHARS = DEFAULT_MAX_STATEMENT_CHARS - 50;

const POSITION_KEYS: ReadonlySet<string> = new Set(["start", "end", "loc", "range", "parent"]);

const SprawlOptions = Schema.Struct({
  root: Schema.optionalKey(Schema.String),
  workspaces: OracleWorkspace.pipe(Schema.Array, Schema.optionalKey),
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

type ShortPair = { readonly law: FeatureOwnedLaw; readonly total: number };

function shortestPair(laws: ReadonlyArray<FeatureOwnedLaw>): ShortPair | undefined {
  const sized = Array.sort(
    Array.flatMap(laws, (law) =>
      law.statementLength === undefined ? [] : [{ law, length: law.statementLength }],
    ),
    Order.make<{ readonly law: FeatureOwnedLaw; readonly length: number }>((a, b) => {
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
  return {
    law: first.length < second.length ? first.law : second.law,
    total: first.length + second.length,
  };
}

function lawList(laws: ReadonlyArray<FeatureOwnedLaw>): string {
  return Array.join(
    Array.map(laws, (law) => `"${law.id}"`),
    ", ",
  );
}

type FeatureLocalLaw = LocalLaw & FeatureOwnedLaw;

const PAIR_REASON = (pair: number, maxPairChars: number): string =>
  `the two shortest statements take ${pair} characters together, within the ${maxPairChars} one readable law holds`;

function sharedHarnesses(
  laws: ReadonlyArray<FeatureLocalLaw>,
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
    if (group.length > MAX_HARNESS_LAWS) {
      const reason = `more than ${MAX_HARNESS_LAWS} laws run one harness`;
      const allSized = Array.every(group, (law) => law.statementLength !== undefined);
      const totalChars = Array.reduce(group, 0, (sum, law) => sum + (law.statementLength ?? 0));
      const fitsOne = allSized && totalChars <= maxPairChars;
      for (const law of group.slice(1)) {
        const advice = fitsOne
          ? CONSOLIDATE
          : `Give distinct workflows their own driver or owns list, and keep each statement within ${maxPairChars} characters. ${CONSOLIDATE}`;
        found.set(
          lawKey(law),
          `Laws ${lawList(group)} in this file share one owns list and one driver, and ${reason}. ${advice}`,
        );
      }
      continue;
    }
    const pair = shortestPair(group);
    if (pair === undefined || pair.total > maxPairChars) {
      continue;
    }
    found.set(
      lawKey(pair.law),
      `Laws ${lawList(group)} in this file share one owns list and one driver, and ${PAIR_REASON(pair.total, maxPairChars)}. ${CONSOLIDATE}`,
    );
  }
  return found;
}

export const harnessSprawl: {
  (maxPairChars: number): (laws: ReadonlyArray<FeatureLocalLaw>) => ReadonlyMap<string, string>;
  (laws: ReadonlyArray<FeatureLocalLaw>, maxPairChars: number): ReadonlyMap<string, string>;
} = Function.dual(
  2,
  (laws: ReadonlyArray<FeatureLocalLaw>, maxPairChars: number): ReadonlyMap<string, string> =>
    new Map(
      Array.flatMap(byFeature(laws), (partition) => [...sharedHarnesses(partition, maxPairChars)]),
    ),
);

export const noSiblingLawSprawl: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description: `Flag laws of one feature that one readable law could hold: laws of one file that share an owns list and a driver when there are more than ${MAX_HARNESS_LAWS} or the two shortest statements total at most maxCombinedChars (${DEFAULT_MAX_PAIR_CHARS} by default); a law whose owned files or functions other laws of the package already own, when its files total at most ${MAX_MODULE_LINES} non-blank lines or another law owns exactly the same code, and the two statements total at most maxCombinedChars; two laws that own code of one same file only, when it has at most ${MAX_MODULE_LINES} non-blank lines and the two statements total at most maxCombinedChars; laws that own only one same file#symbol, when there are more than ${MAX_SYMBOL_LAWS}, whatever their statements total; and laws whose owned code totals at most ${MAX_MICRO_LINES} non-blank lines each, when there are more than ${MAX_MICRO_LAWS}, counted per src/<module> directory when the package is the whole repository. In a shared package that last count applies only to laws that name a feature. Laws of different features are never compared, and files that hold only declarations never count.`,
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          workspaces: WORKSPACES_SCHEMA,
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
    const workspace = owningWorkspace(
      option?.workspaces ?? [],
      rootRelative(option?.root ?? owner.dir, filename),
    );
    return {
      Program(node) {
        const local = lawsInProgram(filename, node);
        const harness = harnessSprawl(local, maxPairChars);
        const packaged = packageSprawl([...local, ...siblingLaws(owner.dir, filename)], {
          packageDir: owner.dir,
          maxPairChars,
          workspace,
        });
        for (const law of local) {
          const key = lawKey(law);
          const detail = harness.get(key) ?? packaged.get(key);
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
