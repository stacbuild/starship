import { Array, Order } from "effect";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { reachesFile } from "./case-table.ts";
import { createHints, declaredBy } from "./hints.ts";
import type { FinishedSearch, Rejection } from "./messages.ts";
import type { PackageClient } from "./package-client.ts";
import type { Tally } from "./tally.ts";
import type { FileCases, OracleFile } from "./unmutated.ts";

export type FoundRejection = { readonly file: string; readonly rejection: Rejection };

export type TrialEnding = FoundRejection | "cut" | "mistyped" | undefined;

type Trial = {
  readonly mutant: Mutant;
  readonly files: Array<OracleFile>;
  readonly next: Map<OracleFile, number | undefined>;
  file: number;
  round: number;
  isOpen: boolean;
  needsTypes: boolean;
  ending: TrialEnding;
};

type TrialsInput = {
  readonly client: PackageClient;
  readonly tally: Tally;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly findMistyped: (mutants: ReadonlyArray<Mutant>) => Promise<ReadonlySet<Mutant>>;
  readonly onError: (error: unknown) => void;
};

type OwnersOf = (mutant: Mutant) => ReadonlySet<string>;

type Trials = {
  readonly open: (file: OracleFile) => void;
  readonly readFile: (file: OracleFile) => void;
  readonly search: (mutants: ReadonlyArray<Mutant>, ownersOf: OwnersOf) => void;
  readonly knowOwners: () => void;
  readonly isOpen: (mutant: Mutant) => boolean;
  readonly follow: (onSettled: (mutant: Mutant) => void) => void;
  readonly endingOf: (mutant: Mutant) => TrialEnding;
  readonly finished: Promise<void>;
};

type Round = { readonly tries: number; readonly likelyTries: number };

const LAST_ROUND: Round = { tries: Infinity, likelyTries: 100 };
const ROUNDS: ReadonlyArray<Round> = [
  { tries: 12, likelyTries: 3 },
  { tries: 48, likelyTries: 20 },
  { tries: 192, likelyTries: 60 },
  LAST_ROUND,
];
const TYPES_BEFORE_ROUND = 3;
const TOGETHER = 16;
const NEAR = 8;
const PIECE_MS = 30;
const OVERHEAD_MS = 0.5;

const roundOf = ({ round }: Trial): Round => ROUNDS[round] ?? LAST_ROUND;

const areNeighbours = (first: Trial, last: Trial, next: Trial): boolean =>
  first.round === next.round &&
  (next.round === 0 ||
    (declaredBy(first.mutant) === declaredBy(next.mutant) &&
      first.mutant.source === next.mutant.source &&
      Math.abs(last.mutant.number - next.mutant.number) < NEAR));

const inGroups = (trials: ReadonlyArray<Trial>): ReadonlyArray<ReadonlyArray<Trial>> => {
  const groups: Array<[Trial, ...Array<Trial>]> = [];
  for (const trial of trials) {
    const group = groups.at(-1);
    if (
      group !== undefined &&
      group.length < TOGETHER &&
      areNeighbours(group[0], group.at(-1) ?? group[0], trial)
    ) {
      group.push(trial);
    } else {
      groups.push([trial]);
    }
  }
  return groups;
};

const addTo = <Key, Value>(map: Map<Key, Array<Value>>, key: Key, value: Value): void => {
  const known = map.get(key);
  if (known === undefined) {
    map.set(key, [value]);
  } else {
    known.push(value);
  }
};

export const createTrials = (input: TrialsInput): Trials => {
  const { client, tally, mutants, onError } = input;
  const files = new Map<string, OracleFile>();
  const trials = new Map<number, Trial>();
  const waiting = new Map<OracleFile, Array<ReadonlyArray<Trial>>>();
  const finished = Promise.withResolvers<void>();
  const hintsFor = createHints(mutants);
  let parked: Array<ReadonlyArray<Trial>> = [];
  let untyped: Array<Trial> = [];
  let awaitingTypes = 0;
  let areOwnersKnown = false;
  let left = 0;
  let onSettled: ((mutant: Mutant) => void) | undefined;

  const finishIfDone = (): void => {
    if (areOwnersKnown && left === 0) {
      finished.resolve();
    }
  };

  const settle = (trial: Trial, ending?: TrialEnding): void => {
    trial.isOpen = false;
    trial.ending = ending;
    left -= 1;
    onSettled?.(trial.mutant);
    if (trial.needsTypes) {
      trial.needsTypes = false;
      awaitingTypes -= 1;
      checkTypesIfReady();
    }
  };

  const checkTypes = async (some: ReadonlyArray<Trial>): Promise<void> => {
    const mistyped = await input.findMistyped(Array.map(some, ({ mutant }) => mutant));
    for (const trial of Array.filter(some, ({ mutant }) => mistyped.has(mutant))) {
      settle(trial, "mistyped");
    }
    startNextRound(Array.filter(some, ({ mutant }) => !mistyped.has(mutant)));
  };

  const checkTypesIfReady = (): void => {
    if (awaitingTypes === 0 && untyped.length > 0) {
      const some = untyped;
      untyped = [];
      checkTypes(some).catch(onError);
    }
  };

  const holdForTypes = (trial: Trial): void => {
    trial.needsTypes = false;
    awaitingTypes -= 1;
    untyped.push(trial);
  };

  const ownerFilesOf = (owners: ReadonlySet<string>): ReadonlyArray<OracleFile> =>
    Array.sort(
      Array.flatMap([...owners], (owner) => {
        const found = files.get(owner);
        return found === undefined ? [] : [found];
      }),
      Order.make<OracleFile>((a, b) => {
        const diff = a.size - b.size;
        return diff < 0 ? -1 : diff > 0 ? 1 : a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
      }),
    );

  const canReach = ({ mutant, next }: Trial, file: OracleFile): boolean => {
    const cases = file.cases();
    const isExhausted = next.has(file) && next.get(file) === undefined;
    return cases === undefined || (reachesFile(cases.table, mutant.number) && !isExhausted);
  };

  const advance = (group: ReadonlyArray<Trial>): void => {
    const byFile = new Map<OracleFile, Array<Trial>>();
    const rest: Array<Trial> = [];
    for (const trial of group) {
      let file = trial.files[trial.file];
      while (file !== undefined && !canReach(trial, file)) {
        trial.file += 1;
        file = trial.files[trial.file];
      }
      if (file === undefined) {
        rest.push(trial);
      } else {
        addTo(byFile, file, trial);
      }
    }
    for (const [file, some] of byFile) {
      const cases = file.cases();
      if (cases === undefined) {
        addTo(waiting, file, some);
      } else {
        attempt(file, cases, some);
      }
    }
    if (rest.length > 0) {
      startNextRound(rest);
    }
  };

  const startNextRound = (rest: ReadonlyArray<Trial>): void => {
    if (!areOwnersKnown) {
      parked.push(rest);
      return;
    }
    const again = Array.filter(rest, (trial) => {
      const hasMore =
        trial.round + 1 < ROUNDS.length && Array.some(trial.files, (file) => canReach(trial, file));
      if (trial.needsTypes && (!hasMore || trial.round + 1 === TYPES_BEFORE_ROUND)) {
        holdForTypes(trial);
        return false;
      }
      if (hasMore) {
        trial.round += 1;
        trial.file = 0;
      } else {
        settle(trial);
      }
      return hasMore;
    });
    if (again.length > 0) {
      advance(again);
    }
    checkTypesIfReady();
    finishIfDone();
  };

  const searchedMutant = (
    { mutant, next }: Trial,
    file: OracleFile,
    { table }: FileCases,
    from = next.get(file) ?? 0,
  ) => ({ number: mutant.number, from, hints: hintsFor(mutant, file.file, table) });

  const searchTogether = async (
    file: OracleFile,
    cases: FileCases,
    group: ReadonlyArray<Trial>,
    msPerCase: number,
  ): Promise<void> => {
    const [first] = group;
    if (first === undefined) {
      return;
    }
    const { tries, likelyTries } = roundOf(first);
    const search = await client.search(
      {
        kind: "search",
        file: file.file,
        bundle: file.file,
        mutants: Array.map(group, (trial) => searchedMutant(trial, file, cases)),
        tries,
        until: Infinity,
        checksWork: first.round > 0,
        callBudget: cases.callBudget,
        horizon: cases.horizon,
      },
      group.length * (OVERHEAD_MS + msPerCase * likelyTries),
    ).done;
    if (search !== undefined) {
      takeSearch(file, cases, group, search);
    }
  };

  const takeSearch = (
    file: OracleFile,
    cases: FileCases,
    group: ReadonlyArray<Trial>,
    { rejected, left: notRejected, unclear, notStarted, tried }: FinishedSearch,
  ): void => {
    tally.countTried(tried);
    const byNumber = new Map(Array.map(group, (trial) => [trial.mutant.number, trial]));
    for (const number of notStarted) {
      const trial = byNumber.get(number);
      if (trial !== undefined) {
        attempt(file, cases, [trial]);
      }
    }
    for (const rejection of rejected) {
      const trial = byNumber.get(rejection.mutant);
      if (trial !== undefined) {
        settle(trial, { file: file.file, rejection });
      }
    }
    for (const number of unclear) {
      const trial = byNumber.get(number);
      if (trial !== undefined) {
        settle(trial, "cut");
      }
    }
    const again = Array.flatMap(notRejected, ({ mutant, next }) => {
      const trial = byNumber.get(mutant);
      if (trial === undefined) {
        return [];
      }
      trial.next.set(file, next);
      return [trial];
    });
    for (const trial of again) {
      trial.file += 1;
    }
    if (again.length > 0) {
      advance(again);
    }
    finishIfDone();
  };

  const searchInPieces = async (
    file: OracleFile,
    cases: FileCases,
    trial: Trial,
    msPerCase: number,
  ): Promise<void> => {
    const { starts } = cases.table;
    const { number } = trial.mutant;
    const from = trial.next.get(file) ?? 0;
    const size = (starts[number + 1] ?? 0) - (starts[number] ?? 0);
    const { tries } = roundOf(trial);
    const end = Math.min(size, from + tries);
    const wanted = Math.round(((end - from) * msPerCase) / PIECE_MS);
    const pieces = Math.max(1, Math.min(client.workers, wanted));
    const startOf = (piece: number): number => from + Math.floor(((end - from) * piece) / pieces);
    const running = globalThis.Array.from({ length: pieces }, (_, piece) => {
      const at = startOf(piece);
      return client.search(
        {
          kind: "search",
          file: file.file,
          bundle: file.file,
          mutants: [searchedMutant(trial, file, cases, at)],
          tries,
          until: piece + 1 < pieces ? startOf(piece + 1) : from + tries,
          checksWork: piece === 0,
          callBudget: cases.callBudget,
          horizon: cases.horizon,
        },
        OVERHEAD_MS + msPerCase * Math.min(LAST_ROUND.likelyTries, end - at),
      );
    });
    let next: number | undefined;
    for (const [piece, { done }] of running.entries()) {
      const search = await done;
      tally.countTried(search?.tried ?? 0);
      const [rejection] = search?.rejected ?? [];
      if (rejection !== undefined || (search?.unclear.length ?? 1) > 0) {
        for (const { cancel } of running.slice(piece + 1)) {
          cancel();
        }
        settle(trial, rejection === undefined ? "cut" : { file: file.file, rejection });
        finishIfDone();
        return;
      }
      next = search?.left[0]?.next;
    }
    trial.next.set(file, next);
    trial.file += 1;
    advance([trial]);
    finishIfDone();
  };

  const attempt = (file: OracleFile, cases: FileCases, group: ReadonlyArray<Trial>): void => {
    const msPerCase = cases.ms / Math.max(1, cases.table.testOf.length);
    for (const some of inGroups(group)) {
      const [first] = some;
      const isAlone =
        first !== undefined &&
        some.length === 1 &&
        first.round > 0 &&
        !cases.table.changedAtLoad.has(first.mutant.number);
      const searching = isAlone
        ? searchInPieces(file, cases, first, msPerCase)
        : searchTogether(file, cases, some, msPerCase);
      searching.catch(onError);
    }
  };

  return {
    open: (file) => {
      files.set(file.file, file);
    },
    readFile: (file) => {
      const groups = waiting.get(file) ?? [];
      waiting.delete(file);
      for (const group of groups) {
        advance(group);
      }
    },
    search: (searched, ownersOf) => {
      const groups = new Map<OracleFile, Array<Trial>>();
      for (const mutant of searched) {
        const owned = ownerFilesOf(ownersOf(mutant));
        const known = trials.get(mutant.number);
        const [first] = owned;
        if (known !== undefined) {
          known.files.push(...Array.filter(owned, (file) => !known.files.includes(file)));
        } else if (first !== undefined) {
          const trial: Trial = {
            mutant,
            files: [...owned],
            next: new Map(),
            file: 0,
            round: 0,
            isOpen: true,
            needsTypes: mutant.schema === true,
            ending: undefined,
          };
          trials.set(mutant.number, trial);
          left += 1;
          awaitingTypes += trial.needsTypes ? 1 : 0;
          addTo(groups, first, trial);
        }
      }
      for (const group of groups.values()) {
        advance(group);
      }
    },
    knowOwners: () => {
      areOwnersKnown = true;
      const groups = parked;
      parked = [];
      for (const group of groups) {
        advance(group);
      }
      finishIfDone();
    },
    isOpen: ({ number }) => trials.get(number)?.isOpen === true,
    follow: (listener) => {
      onSettled = listener;
    },
    endingOf: ({ number }) => trials.get(number)?.ending,
    finished: finished.promise,
  };
};
