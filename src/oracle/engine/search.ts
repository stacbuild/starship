import { Array, Function, Order, String } from "effect";
import { callBudget as budgetFor } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { CaseTable } from "./case-table.ts";
import { casesReaching } from "./case-table.ts";
import type { CaseWatch } from "./case-watch.ts";
import { describeFailure } from "./error-text.ts";
import type { CasePlace, CaseRun, KeptModules } from "./kept-modules.ts";
import type {
  CaseSearch,
  FinishedSearch,
  LeftMutant,
  Rejection,
  SearchedMutant,
} from "./messages.ts";
import type { Spent } from "./meter.ts";
import { NOTHING_SPENT, minus, plus, startMeter } from "./meter.ts";

export type SearchedFile = {
  readonly table: CaseTable;
  readonly keep: (
    request: { readonly mutant: number | null } & Pick<CaseSearch, "callBudget">,
  ) => Promise<KeptModules>;
  kept: KeptModules | undefined;
};

type Outcome =
  | { readonly kind: "rejected"; readonly rejection: Rejection }
  | { readonly kind: "unclear" }
  | { readonly kind: "needs own modules" };

type WorkCheck = { left: number; readonly ran: Array<number> };

type Attempt = (place: number) => Promise<Outcome | undefined>;

const REMEMBERED_PLACES = 32;
const CASES_PER_HINT = 4;
const LONGEST_WORK_CHECK = 8;
const WORK_CHECKS = 2;
const LONGEST_MESSAGE = 2000;
const UNCLEAR: Outcome = { kind: "unclear" };
const NEEDS_OWN_MODULES: Outcome = { kind: "needs own modules" };

const placeIn = (table: CaseTable, place: number, maxBudget: number): CasePlace => {
  const test = table.testOf[place] ?? 0;
  return {
    key: table.tests[test] ?? "",
    history: table.historyOf[place] ?? 0,
    route: table.routes[test] ?? "",
    callBudget: Math.min(maxBudget, budgetFor(table.calls[place])),
  };
};

export const searchCases: {
  (
    search: CaseSearch,
    watch: CaseWatch,
    isCancelled?: () => boolean,
  ): (file: SearchedFile) => Promise<FinishedSearch>;
  (
    file: SearchedFile,
    search: CaseSearch,
    watch: CaseWatch,
    isCancelled?: () => boolean,
  ): Promise<FinishedSearch>;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null && "table" in args[0],
  async (
    file: SearchedFile,
    { mutants, tries, until, checksWork, callBudget }: CaseSearch,
    watch: CaseWatch,
    isCancelled: () => boolean = () => false,
  ): Promise<FinishedSearch> => {
    const { table } = file;
    const recent: Array<number> = [];
    const isReaching = new Uint8Array(table.testOf.length);
    let tried = 0;
    let loading = NOTHING_SPENT;

    const kept = async (): Promise<KeptModules> => {
      if (file.kept === undefined) {
        const spentLoading = startMeter();
        file.kept = await file.keep({ mutant: null, callBudget });
        loading = plus(loading, spentLoading());
      }
      return file.kept;
    };

    const forget = (): void => {
      file.kept = undefined;
    };

    const runKept = async (place: number, mutant: number | null): Promise<CaseRun> => {
      const modules = await kept();
      return modules.run(placeIn(table, place, callBudget), mutant, watch);
    };

    const passUnmutated = async (place: number): Promise<CaseRun | undefined> => {
      const run = await runKept(place, null);
      const known = table.observed[place];
      if (run.ending !== "passed" || (known !== undefined && run.observed !== known)) {
        return undefined;
      }
      return run;
    };

    const remember = (place: number): void => {
      if ((table.calls[place] ?? 0) > table.expensive) {
        return;
      }
      const known = recent.indexOf(place);
      if (known >= 0) {
        recent.splice(known, 1);
      }
      recent.unshift(place);
      recent.splice(REMEMBERED_PLACES);
    };

    const rejectedBy = (mutant: number, place: number, run: CaseRun): Outcome => {
      remember(place);
      return {
        kind: "rejected",
        rejection: {
          mutant,
          place,
          byWork: false,
          calls: run.calls,
          row: run.isClocked
            ? { observed: run.observed, clocked: true }
            : { observed: run.observed },
          route: run.route,
          verdicts: run.verdicts,
          message: String.slice(0, LONGEST_MESSAGE)(describeFailure(run.error)),
        },
      };
    };

    const workChecksOf = (mutant: number, reaching: Int32Array): Map<number, WorkCheck> => {
      const checks = new Map<number, WorkCheck>();
      for (const place of reaching) {
        const test = table.testOf[place] ?? 0;
        const bound = table.workBounds.get(test);
        const known = checks.get(test);
        if (known !== undefined) {
          known.left += 1;
        } else if (bound !== undefined && !bound.outside.has(mutant)) {
          checks.set(test, { left: 1, ran: [] });
        }
      }
      return checks;
    };

    const outrunsWorkBound = async (
      mutant: number,
      test: number,
      ran: ReadonlyArray<number>,
    ): Promise<Outcome | undefined> => {
      const { calls = 0, ratio = Infinity } = table.workBounds.get(test) ?? {};
      let more = 0;
      for (const place of ran) {
        const unmutated = await passUnmutated(place);
        if (unmutated === undefined) {
          return NEEDS_OWN_MODULES;
        }
        more += (await runKept(place, mutant)).calls - unmutated.calls;
      }
      if (100 * (calls + more) <= Math.round(100 * ratio) * calls) {
        return undefined;
      }
      return {
        kind: "rejected",
        rejection: {
          mutant,
          place: ran.at(-1) ?? 0,
          byWork: true,
          calls: calls + more,
          row: {},
          route: table.routes[test],
          verdicts: [],
          message: "",
        },
      };
    };

    const inKeptModules = async (
      { number: mutant, from }: SearchedMutant,
      reaching: Int32Array,
    ): Promise<Outcome | LeftMutant> => {
      const seen = new Set<number>();
      const work = workChecksOf(mutant, reaching);
      let hasMetMutant = false;

      const leaveModules = (): Outcome => {
        if (hasMetMutant) {
          forget();
        }
        return NEEDS_OWN_MODULES;
      };

      const attempt: Attempt = async (place) => {
        if (isCancelled()) {
          if (hasMetMutant) {
            forget();
          }
          return UNCLEAR;
        }
        if (seen.has(place)) {
          return undefined;
        }
        seen.add(place);
        tried += 1;
        const run = await runKept(place, mutant);
        if (run.ending === "cut") {
          forget();
          return UNCLEAR;
        }
        if (!run.isRejected && !run.touchedMutant && isReaching[place] === 1) {
          return leaveModules();
        }
        hasMetMutant ||= run.touchedMutant;
        if (run.isRejected) {
          if ((await passUnmutated(place)) !== undefined) {
            const again = await runKept(place, mutant);
            if (again.isRejected) {
              return rejectedBy(mutant, place, again);
            }
            if (again.ending === "cut") {
              forget();
              return UNCLEAR;
            }
          }
          hasMetMutant = true;
          return leaveModules();
        }
        const test = table.testOf[place] ?? 0;
        const check = work.get(test);
        if (check === undefined) {
          return undefined;
        }
        if (run.ending === "failed") {
          work.delete(test);
          return undefined;
        }
        check.left -= 1;
        check.ran.push(place);
        const outrun = check.left > 0 ? undefined : await outrunsWorkBound(mutant, test, check.ran);
        return outrun?.kind === "needs own modules" ? leaveModules() : outrun;
      };

      const nearlyWhole = (): ReadonlyArray<number> =>
        Array.map(
          Array.sort(
            Array.filter([...work], ([, { left }]) => left <= LONGEST_WORK_CHECK),
            Order.make<readonly [number, WorkCheck]>(([, a], [, b]) => {
              const diff = a.left - b.left;
              return diff < 0 ? -1 : diff > 0 ? 1 : 0;
            }),
          ).slice(0, WORK_CHECKS),
          ([test]) => test,
        );

      for (const place of recent.slice()) {
        const outcome =
          isReaching[place] === 1 && seen.size < tries ? await attempt(place) : undefined;
        if (outcome !== undefined) {
          return outcome;
        }
      }
      for (const test of checksWork ? nearlyWhole() : []) {
        for (const place of reaching) {
          const outcome = table.testOf[place] === test ? await attempt(place) : undefined;
          if (outcome !== undefined) {
            return outcome;
          }
        }
      }
      return inOrder(mutant, from, reaching, seen, attempt);
    };

    const inOrder = async (
      mutant: number,
      from: number,
      order: Int32Array,
      seen: ReadonlySet<number>,
      attempt: Attempt,
    ): Promise<Outcome | LeftMutant> => {
      let at = from;
      while (at < order.length && (until < Infinity ? at < until : seen.size < tries)) {
        const outcome = await attempt(order[at] ?? 0);
        if (outcome !== undefined) {
          return outcome;
        }
        at += 1;
      }
      return { mutant, next: at < order.length ? at : undefined };
    };

    const inOwnModules = async (
      { number: mutant, from, hints }: SearchedMutant,
      reaching: Int32Array,
    ): Promise<Outcome | LeftMutant> => {
      const isLate = table.changedAtLoad.has(mutant);
      const seen = new Set<number>();
      let ran = 0;
      let own: KeptModules;
      try {
        own = await file.keep({ mutant, callBudget });
      } catch {
        return UNCLEAR;
      }
      const repeatInFreshModules = async (place: number): Promise<Outcome> => {
        let fresh: KeptModules;
        try {
          fresh = await file.keep({ mutant, callBudget });
        } catch {
          return UNCLEAR;
        }
        const at = placeIn(table, place, callBudget);
        if (!(await fresh.has(at))) {
          return UNCLEAR;
        }
        const again = await fresh.run(at, mutant, watch);
        if (again.ending === "cut") {
          forget();
          return UNCLEAR;
        }
        return again.isRejected ? rejectedBy(mutant, place, again) : UNCLEAR;
      };
      const attempt: Attempt = async (place) => {
        if (isCancelled()) {
          return UNCLEAR;
        }
        if (seen.has(place)) {
          return undefined;
        }
        seen.add(place);
        tried += 1;
        const at = placeIn(table, place, callBudget);
        if (!(await own.has(at))) {
          return undefined;
        }
        const isFirst = ran === 0;
        ran += 1;
        const run = await own.run(at, mutant, watch);
        if (run.ending === "cut") {
          forget();
          return UNCLEAR;
        }
        if (!run.isRejected) {
          return undefined;
        }
        if ((await passUnmutated(place)) === undefined) {
          forget();
          return UNCLEAR;
        }
        return isFirst ? rejectedBy(mutant, place, run) : repeatInFreshModules(place);
      };
      for (const place of recent.slice()) {
        const isLikely = isLate || isReaching[place] === 1;
        const outcome = isLikely && seen.size < tries ? await attempt(place) : undefined;
        if (outcome !== undefined) {
          return outcome;
        }
      }
      const hinted = Array.flatMap(hints, (hint) =>
        globalThis.Array.from(casesReaching(table, hint).subarray(0, CASES_PER_HINT)),
      );
      const order = Int32Array.from([...reaching, ...hinted, ...table.order]);
      return inOrder(mutant, from, order, seen, attempt);
    };

    const searchMutant = async (mutant: SearchedMutant): Promise<Outcome | LeftMutant> => {
      const reaching = casesReaching(table, mutant.number);
      for (const place of reaching) {
        isReaching[place] = 1;
      }
      const isLate = table.changedAtLoad.has(mutant.number);
      let outcome = isLate ? NEEDS_OWN_MODULES : await inKeptModules(mutant, reaching);
      if ("kind" in outcome && outcome.kind === "needs own modules") {
        outcome = await inOwnModules(mutant, reaching);
      }
      for (const place of reaching) {
        isReaching[place] = 0;
      }
      return outcome;
    };

    const rejected: Array<Rejection> = [];
    const left: Array<LeftMutant> = [];
    const spent: Array<Spent & { readonly mutant: number }> = [];
    for (const [index, mutant] of mutants.entries()) {
      if (isCancelled()) {
        const notStarted = Array.map(mutants.slice(index), ({ number }) => number);
        return { rejected, left, unclear: [], notStarted, tried, spent };
      }
      loading = NOTHING_SPENT;
      const spentOnMutant = startMeter();
      const outcome = await searchMutant(mutant);
      spent.push({ mutant: mutant.number, ...minus(spentOnMutant(), loading) });
      if (!("kind" in outcome)) {
        left.push(outcome);
      } else if (outcome.kind === "rejected") {
        rejected.push(outcome.rejection);
      } else {
        const notStarted = Array.map(mutants.slice(index + 1), ({ number }) => number);
        return { rejected, left, unclear: [mutant.number], notStarted, tried, spent };
      }
    }
    return { rejected, left, unclear: [], notStarted: [], tried, spent };
  },
);
