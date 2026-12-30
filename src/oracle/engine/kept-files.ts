import { Array, Equivalence, Order, Record, Result, Schema } from "effect";
import { targetsOf } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Baseline } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { BaselineFile, JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import type { Owners } from "./ownership.ts";
import { TYPE_ERROR } from "./type-rejections.ts";

export const FILE_RESULTS = "oracle-files.json";

const Text = Schema.String;
const Texts = Schema.Array(Schema.String);

const KeptResult = Schema.Struct({
  place: Text,
  isReached: Schema.Boolean,
  owners: Schema.optionalKey(Texts),
  judgement: Schema.Struct({
    outcome: Schema.Literals(["killed", TYPE_ERROR]),
    class: Schema.optionalKey(Text),
    by: Schema.optionalKey(Texts),
    laws: Schema.optionalKey(Texts),
    randomAlso: Schema.optionalKey(Schema.Boolean),
    changedTests: Schema.optionalKey(Texts),
  }).pipe(Schema.optionalKey),
});

type KeptResult = typeof KeptResult.Type;

export const KeptFile = Schema.Struct({
  file: Text,
  baseline: Schema.Struct({
    file: Text,
    replays: Schema.Boolean,
    tests: Schema.Array(
      Schema.Struct({
        key: Text,
        fullName: Text,
        names: Schema.optionalKey(Texts),
        state: Schema.Literals(["passed", "skipped"]),
        message: Text,
      }),
    ),
  }),
  results: Schema.Array(KeptResult),
});

export type KeptFile = typeof KeptFile.Type;

export const isKeptFiles = KeptFile.pipe(Schema.Array, Schema.is);

export const KeptFilesText = KeptFile.pipe(Schema.Array, Schema.fromJsonString);

type Judged = { readonly result: JudgedMutant; readonly killedIn: string | undefined };

type Reuse = {
  readonly judged: (baseline: Baseline, oracleFiles: ReadonlySet<string>) => ReadonlyArray<Judged>;
  readonly mutants: ReadonlySet<Mutant>;
  readonly opens: (path: string) => boolean;
};

type ReuseRequest = {
  readonly kept: ReadonlyMap<string, KeptFile>;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly owners: Owners;
  readonly findMistyped: (mutants: ReadonlyArray<Mutant>) => Promise<ReadonlySet<Mutant>>;
};

type FileResultsRequest = {
  readonly kept: ReadonlyMap<string, KeptFile>;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly owners: Owners;
  readonly baseline: ReadonlyMap<string, BaselineFile>;
  readonly judged: ReadonlyArray<Judged>;
};

type Found = {
  readonly mutant: Mutant;
  readonly judgement: NonNullable<KeptResult["judgement"]>;
  readonly file: string;
  readonly owners: ReadonlyArray<string> | undefined;
};

const inOrder = Array.sort(Order.String);
const isSameList = Array.makeEquivalence(Equivalence.String);

const judgementOf = ({
  outcome,
  class: reason,
  by,
  laws,
  randomAlso,
  changedTests,
}: JudgedMutant): KeptResult["judgement"] => ({
  outcome: outcome === TYPE_ERROR ? TYPE_ERROR : "killed",
  ...Record.filter(
    { class: reason, by, laws, randomAlso, changedTests },
    (each) => each !== undefined,
  ),
});

const NOTHING_KEPT: Reuse = { judged: () => [], mutants: new Set(), opens: () => true };

const placesOf = (mutants: ReadonlyArray<Mutant>): ReadonlyMap<number, string> => {
  const seen = new Map<string, number>();
  return new Map(
    Array.map(mutants, ({ number, source, position, operator }) => {
      const site = `${source}\0${position}\0${operator}`;
      const count = seen.get(site) ?? 0;
      seen.set(site, count + 1);
      return [number, `${site}\0${count}`];
    }),
  );
};

export const planReuse = async ({
  kept,
  mutants,
  owners,
  findMistyped,
}: ReuseRequest): Promise<Reuse> => {
  if (kept.size === 0) {
    return NOTHING_KEPT;
  }
  const places = placesOf(mutants);
  const byFile = new Map(
    Array.map([...kept], ([path, { results }]) => [
      path,
      new Map(Array.map(results, (result) => [result.place, result])),
    ]),
  );
  const killed: Array<Found> = [];
  const rejected: Array<Found> = [];
  const needed = new Set<string>();
  const need = (mutant: Mutant): void => {
    for (const owner of owners.at(mutant.source, mutant.position).owners) {
      needed.add(owner);
    }
  };
  for (const mutant of mutants) {
    const place = places.get(mutant.number) ?? "";
    const files = inOrder(owners.at(mutant.source, mutant.position).owners);
    const names = Array.flatMap(files, (file) => [kept.get(file)?.file ?? []].flat());
    const found = Array.flatMap(files, (file): ReadonlyArray<Found> => {
      const result = byFile.get(file)?.get(place);
      return result?.judgement === undefined
        ? []
        : [{ mutant, judgement: result.judgement, file, owners: result.owners }];
    });
    const [kill] = Array.filter(found, ({ judgement }) => judgement.outcome === "killed");
    const [first] = Array.filter(found, (each) => isSameList(each.owners ?? [], names));
    if (kill !== undefined) {
      killed.push(kill);
    } else if (first !== undefined && names.length === files.length) {
      rejected.push(first);
    } else {
      need(mutant);
    }
  }
  const mistyped = await findMistyped(Array.map(rejected, ({ mutant }) => mutant));
  for (const { mutant } of rejected) {
    if (!mistyped.has(mutant)) {
      need(mutant);
    }
  }
  const reused = [...killed, ...Array.filter(rejected, ({ mutant }) => mistyped.has(mutant))];
  const opens = (path: string): boolean => !kept.has(path) || needed.has(path);
  const reachedBefore = (mutant: Mutant): ReadonlyArray<string> =>
    Array.filter(
      [...owners.at(mutant.source, mutant.position).owners],
      (file) =>
        !opens(file) && byFile.get(file)?.get(places.get(mutant.number) ?? "")?.isReached === true,
    );
  return {
    judged: (baseline, oracleFiles) =>
      Array.map(reused, ({ mutant, judgement, file }) => ({
        result: {
          ...mutant,
          oracleFiles: inOrder([
            ...reachedBefore(mutant),
            ...targetsOf(
              mutant,
              baseline,
              owners.at(mutant.source, mutant.position).owners,
              oracleFiles,
            ).oracleTargets,
          ]),
          ordinaryFiles: [],
          ...judgement,
          seconds: 0,
        },
        killedIn: judgement.outcome === "killed" ? file : undefined,
      })),
    mutants: new Set(Array.map(reused, ({ mutant }) => mutant)),
    opens,
  };
};

export const keptBaseline = ({ baseline }: KeptFile): BaselineFile => ({
  file: baseline.file,
  ordinary: false,
  replays: baseline.replays,
  tests: baseline.tests,
  failure: undefined,
  laws: undefined,
});

const passedTests = (tests: BaselineFile["tests"]): KeptFile["baseline"]["tests"] | undefined => {
  const passed = Array.flatMap(tests, ({ state, ...test }) =>
    state === "failed" ? [] : [{ ...test, state }],
  );
  return passed.length === tests.length ? passed : undefined;
};

export const fileResultsText = ({
  kept,
  mutants,
  owners,
  baseline,
  judged,
}: FileResultsRequest): string => {
  const places = placesOf(mutants);
  const found = new Map(
    Array.map([...baseline.keys()], (path) => [path, new Map<string, KeptResult>()]),
  );
  for (const [path, results] of found) {
    for (const result of kept.get(path)?.results ?? []) {
      results.set(result.place, result);
    }
  }
  const nameOf = (path: string): string | undefined => (baseline.get(path) ?? kept.get(path))?.file;
  for (const { result, killedIn } of judged) {
    const { number, source, position, oracleFiles = [] } = result;
    const place = number === undefined ? undefined : places.get(number);
    if (place === undefined || position === undefined) {
      continue;
    }
    const files = inOrder(owners.at(source, position).owners);
    const names = Array.flatMap(files, (file) => [nameOf(file) ?? []].flat());
    for (const file of files) {
      const results = found.get(file);
      const judgement =
        result.outcome === TYPE_ERROR || killedIn === file
          ? judgementOf(result)
          : results?.get(place)?.judgement;
      results?.set(place, {
        place,
        isReached: oracleFiles.includes(file),
        ...Record.filter({ owners: names, judgement }, (each) => each !== undefined),
      });
    }
  }
  const files = Array.flatMap(
    [...baseline],
    ([path, { file, replays, tests }]): ReadonlyArray<KeptFile> => {
      const passed = passedTests(tests);
      return passed === undefined
        ? []
        : [
            {
              file,
              baseline: { file, replays, tests: passed },
              results: [...(found.get(path)?.values() ?? [])],
            },
          ];
    },
  );
  return Result.getOrThrow(Schema.encodeResult(KeptFilesText)(files));
};
