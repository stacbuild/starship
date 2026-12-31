import { Array, Function, Order, String } from "effect";
import { join } from "node:path";
import type { OwnedCode } from "./callee-graph.ts";
import { codeKey } from "./callee-graph.ts";
import { logicTargets } from "./declaration-only-laws.ts";
import type { OwnedLaw } from "./package-laws.ts";
import { nonBlankLines } from "./package-laws.ts";
import { ownedCode } from "./redundant-laws.ts";
import type { OracleWorkspace } from "./workspaces.ts";

export const MAX_MODULE_LINES = 200;

export const MAX_MICRO_LINES = 70;

export const MAX_MICRO_LAWS = 2;

export const MAX_SYMBOL_LAWS = 3;

export const CONSOLIDATE =
  "Consolidate the laws that state one capability: rewrite them as one cohesive headline and plain rules without repetition, and keep every state, constructed history, and calibration. Never paste unrelated bullets onto an unrelated headline.";

export type FeatureOwnedLaw = OwnedLaw & { readonly feature?: string | undefined };

type PackageSprawlOptions = {
  readonly packageDir: string;
  readonly maxPairChars: number;
  readonly workspace: OracleWorkspace | undefined;
};

type MeasuredLaw = {
  readonly law: FeatureOwnedLaw;
  readonly targets: ReadonlyArray<OwnedCode>;
  readonly files: ReadonlySet<string>;
  readonly lines: number;
};

type CoverKind = "same-code" | "covered" | "same-module";

type Cover = {
  readonly law: MeasuredLaw;
  readonly total: number;
  readonly kind: CoverKind;
};

export function lawKey({ path, id }: Pick<OwnedLaw, "path" | "id">): string {
  return `${path}#${id}`;
}

export function byFeature<A extends { readonly feature?: string | undefined }>(
  laws: ReadonlyArray<A>,
): ReadonlyArray<ReadonlyArray<A>> {
  const groups = new Map<string, ReadonlyArray<A>>();
  for (const law of laws) {
    const feature = law.feature ?? "";
    groups.set(feature, [...(groups.get(feature) ?? []), law]);
  }
  return [...groups.values()];
}

const quoted = (laws: ReadonlyArray<MeasuredLaw>): string =>
  Array.join(
    Array.map(laws, ({ law }) => `"${law.id}"`),
    ", ",
  );

const listed = (targets: ReadonlyArray<OwnedCode>): string =>
  Array.join(
    Array.map(targets, ({ file, name }) => (name === undefined ? file : `${file}#${name}`)),
    ", ",
  );

const byPlace: Order.Order<MeasuredLaw> = Order.make((a, b) => {
  const byPath = String.localeCompare(b.law.path)(a.law.path);
  return byPath !== 0 ? byPath : String.localeCompare(b.law.id)(a.law.id);
});

const foldFirst: Order.Order<MeasuredLaw> = Order.combineAll([
  Order.mapInput(Order.Number, ({ targets }: MeasuredLaw) => targets.length),
  Order.mapInput(Order.Number, ({ law }: MeasuredLaw) => law.statementLength ?? 0),
  Order.flip(byPlace),
]);

function measured(law: FeatureOwnedLaw, packageDir: string): ReadonlyArray<MeasuredLaw> {
  const targets = logicTargets(law.owns, packageDir);
  if (targets === undefined || targets.length === 0) {
    return [];
  }
  const files = new Set(Array.map(targets, ({ file }) => file));
  let lines = 0;
  for (const file of files) {
    const count = nonBlankLines(join(packageDir, file));
    if (count === undefined) {
      return [];
    }
    lines += count;
  }
  return [{ law, targets, files, lines }];
}

function covers(outer: OwnedCode, inner: OwnedCode): boolean {
  return (
    outer.file === inner.file &&
    (outer.name === undefined ||
      (inner.name !== undefined && String.startsWith(`${outer.name}.`)(`${inner.name}.`)))
  );
}

const ownsTarget = (law: MeasuredLaw, target: OwnedCode): boolean =>
  Array.some(law.targets, (owned) => covers(owned, target));

const ownsAll = (law: MeasuredLaw, targets: ReadonlyArray<OwnedCode>): boolean =>
  Array.every(targets, (target) => ownsTarget(law, target));

const isSameSet = (a: MeasuredLaw, b: MeasuredLaw): boolean => {
  const keys = new Set(Array.map(a.targets, codeKey));
  return (
    a.targets.length === b.targets.length &&
    Array.every(b.targets, (target) => keys.has(codeKey(target)))
  );
};

const isSameModule = (a: MeasuredLaw, b: MeasuredLaw): boolean =>
  a.files.size === 1 &&
  b.files.size === 1 &&
  a.lines <= MAX_MODULE_LINES &&
  Array.every([...a.files], (file) => b.files.has(file));

function coverKind(
  law: MeasuredLaw,
  other: MeasuredLaw,
  isCovered: boolean,
): CoverKind | undefined {
  if (isSameSet(law, other)) {
    return "same-code";
  }
  if (
    isCovered &&
    law.lines <= MAX_MODULE_LINES &&
    Array.some(law.targets, (target) => ownsTarget(other, target))
  ) {
    return "covered";
  }
  return isSameModule(law, other) && !ownsAll(law, other.targets) ? "same-module" : undefined;
}

function coverRank(law: MeasuredLaw, { kind, law: other }: Cover): number {
  if (kind === "same-code") {
    return 0;
  }
  if (kind === "same-module") {
    return 3;
  }
  return ownsAll(other, law.targets) ? 1 : 2;
}

function coverOf(
  law: MeasuredLaw,
  others: ReadonlyArray<MeasuredLaw>,
  lengths: ReadonlyMap<string, number>,
  maxPairChars: number,
): Cover | undefined {
  const length = lengths.get(lawKey(law.law));
  if (length === undefined) {
    return undefined;
  }
  const isCovered = Array.every(law.targets, (target) =>
    Array.some(others, (other) => ownsTarget(other, target)),
  );
  const fitting = Array.flatMap(others, (other): ReadonlyArray<Cover> => {
    const total = length + (lengths.get(lawKey(other.law)) ?? Number.POSITIVE_INFINITY);
    const kind = coverKind(law, other, isCovered);
    return kind !== undefined && total <= maxPairChars ? [{ law: other, total, kind }] : [];
  });
  return Array.sort(
    fitting,
    Order.combineAll([
      Order.mapInput(Order.Number, (cover: Cover) => coverRank(law, cover)),
      Order.mapInput(Order.Number, (cover: Cover) => cover.total),
      Order.mapInput(byPlace, (cover: Cover) => cover.law),
    ]),
  )[0];
}

function coverDetail(
  law: MeasuredLaw,
  cover: Cover,
  pool: ReadonlyArray<MeasuredLaw>,
  maxPairChars: number,
): string {
  const { id } = law.law;
  const fits = `at least two of these laws take ${cover.total} characters combined, within the ${maxPairChars} one readable law holds`;
  if (cover.kind === "same-module") {
    const group = Array.filter(pool, (other) => isSameModule(law, other));
    return `Laws ${quoted(group)} each own only code of ${Array.join([...law.files], ", ")}, a module of ${law.lines} non-blank lines, and ${fits}. ${CONSOLIDATE}`;
  }
  if (cover.kind === "same-code") {
    const group = Array.filter(pool, (other) => isSameSet(law, other));
    const size =
      law.files.size === 1
        ? `a module of ${law.lines} non-blank lines`
        : `${law.lines} non-blank lines together`;
    return `Laws ${quoted(group)} each own only ${listed(law.targets)}, ${size}, and ${fits}. ${CONSOLIDATE}`;
  }
  const owners = Array.filter(
    pool,
    (other) => other !== law && Array.some(law.targets, (target) => ownsTarget(other, target)),
  );
  return `Law "${id}" owns only ${listed(law.targets)} (${law.files.size === 1 ? "a module" : "modules"} of ${law.lines} non-blank lines), which ${owners.length === 1 ? "law" : "laws"} ${quoted(owners)} already ${owners.length === 1 ? "owns" : "own"}, and ${fits}. ${CONSOLIDATE}`;
}

function coveredLaws(
  laws: ReadonlyArray<MeasuredLaw>,
  maxPairChars: number,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const lengths = new Map(
    Array.flatMap(laws, ({ law }) =>
      law.statementLength === undefined ? [] : [[lawKey(law), law.statementLength] as const],
    ),
  );
  for (const law of Array.sort(laws, foldFirst)) {
    const pool = Array.filter(laws, (other) => !found.has(lawKey(other.law)));
    const others = Array.filter(pool, (other) => other !== law);
    const cover = coverOf(law, others, lengths, maxPairChars);
    if (cover !== undefined) {
      found.set(lawKey(law.law), coverDetail(law, cover, pool, maxPairChars));
      lengths.set(lawKey(cover.law.law), cover.total);
    }
  }
  return found;
}

const isFeatured = ({ law }: MeasuredLaw): boolean => (law.feature ?? "") !== "";

const ofFeature = (law: MeasuredLaw): string =>
  isFeatured(law) ? ` of feature "${law.law.feature}"` : "";

function onlySymbol({ law }: MeasuredLaw): string | undefined {
  const [key, ...others] = Array.dedupe(
    Array.flatMap(law.owns, (entry) => {
      const code = ownedCode(entry);
      return code === undefined ? [] : [codeKey(code)];
    }),
  );
  return key !== undefined && String.includes("#")(key) && others.length === 0 ? key : undefined;
}

function symbolLaws(laws: ReadonlyArray<MeasuredLaw>): ReadonlyMap<string, string> {
  const symbols = Array.dedupe(
    Array.flatMap(laws, (law) => {
      const symbol = onlySymbol(law);
      return symbol === undefined ? [] : [symbol];
    }),
  );
  return new Map(
    Array.flatMap(symbols, (symbol) => {
      const group = Array.sort(
        Array.filter(laws, (law) => onlySymbol(law) === symbol),
        byPlace,
      );
      return Array.map(
        group.length > MAX_SYMBOL_LAWS ? group : [],
        (law) =>
          [
            lawKey(law.law),
            `Laws ${quoted(group)} each own only ${symbol}: ${group.length} laws${ofFeature(law)} own that one symbol, and the limit is ${MAX_SYMBOL_LAWS}. ${CONSOLIDATE}`,
          ] as const,
      );
    }),
  );
}

const WHOLE_PACKAGE = "This package";

function modulesOf(
  { files }: MeasuredLaw,
  workspace: OracleWorkspace | undefined,
): ReadonlyArray<string> {
  return workspace?.dir === "."
    ? Array.dedupe(
        Array.map([...files], (file) => {
          const [root = "", name, inner] = String.split(file, "/");
          return name === undefined || inner === undefined ? root : `${root}/${name}`;
        }),
      )
    : [WHOLE_PACKAGE];
}

function microDetails(
  laws: ReadonlyArray<MeasuredLaw>,
  module: string,
): ReadonlyArray<readonly [string, string]> {
  const [keep, ...rest] = Array.sort(
    laws,
    Order.combineAll([
      Order.flip(Order.mapInput(Order.Number, ({ lines }: MeasuredLaw) => lines)),
      byPlace,
    ]),
  );
  if (keep === undefined || rest.length < MAX_MICRO_LAWS) {
    return [];
  }
  const sizes = Array.join(
    Array.map([keep, ...rest], ({ law, lines }) => `"${law.id}" ${lines}`),
    ", ",
  );
  return Array.map(
    rest,
    ({ law }) =>
      [
        lawKey(law),
        `${module} has ${laws.length} laws${ofFeature(keep)} whose owned code totals at most ${MAX_MICRO_LINES} non-blank lines each (${sizes}), and the limit is ${MAX_MICRO_LAWS}. ${CONSOLIDATE} The rules of a helper can also join the law of the workflow that calls it.`,
      ] as const,
  );
}

function microLaws(
  laws: ReadonlyArray<MeasuredLaw>,
  workspace: OracleWorkspace | undefined,
): ReadonlyMap<string, string> {
  const micro = Array.filter(
    laws,
    (law) => law.lines <= MAX_MICRO_LINES && (workspace?.kind !== "shared" || isFeatured(law)),
  );
  const modules = Array.dedupe(Array.flatMap(micro, (law) => modulesOf(law, workspace)));
  return new Map(
    Array.flatMap(modules, (module) =>
      microDetails(
        Array.filter(micro, (law) => modulesOf(law, workspace).includes(module)),
        module,
      ),
    ),
  );
}

export const packageSprawl: {
  (
    options: PackageSprawlOptions,
  ): (laws: ReadonlyArray<FeatureOwnedLaw>) => ReadonlyMap<string, string>;
  (
    laws: ReadonlyArray<FeatureOwnedLaw>,
    options: PackageSprawlOptions,
  ): ReadonlyMap<string, string>;
} = Function.dual(
  2,
  (
    laws: ReadonlyArray<FeatureOwnedLaw>,
    { packageDir, maxPairChars, workspace }: PackageSprawlOptions,
  ): ReadonlyMap<string, string> =>
    new Map(
      Array.flatMap(byFeature(laws), (partition) => {
        const all = Array.flatMap(partition, (law) => measured(law, packageDir));
        const covered = coveredLaws(all, maxPairChars);
        const micro = microLaws(
          Array.filter(all, ({ law }) => !covered.has(lawKey(law))),
          workspace,
        );
        return [...micro, ...covered, ...symbolLaws(all)];
      }),
    ),
);
