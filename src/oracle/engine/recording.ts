import { Array, String } from "effect";
import type { ShownOperand, TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import mutationSwitch from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";
import type { HistoryFollower } from "./histories.ts";
import type { RecordedTest } from "./messages.ts";
import type { CopySites } from "./sites.ts";

type SiteRecord = {
  readonly hits: Set<number>;
  readonly infected: Set<number>;
  readonly operands: Map<number, readonly [ShownOperand, ShownOperand]>;
  readonly outcomes: Map<number, [whenTrue: boolean, whenFalse: boolean]>;
};

type SiteRows = Required<Pick<TestRow, "hits" | "infected" | "operands" | "outcomes">>;

export type Recording = CopySites &
  HistoryFollower & {
    readonly ofTest: () => SiteRows;
    readonly ofHistories: () => Pick<RecordedTest, "outside" | "histories">;
    readonly ofBackground: () => SiteRows;
  };

type HistoryRecord = {
  readonly changed: Set<number>;
  readonly from: number;
  calls: number;
  observed: string;
  isJudged: boolean;
};

const LONGEST_TEXT = 40;
const KEPT_TEXT = 37;
const DIGEST_LENGTH = 8;

const emptyRecord = (): SiteRecord => ({
  hits: new Set(),
  infected: new Set(),
  operands: new Map(),
  outcomes: new Map(),
});

const rowsOf = (record: SiteRecord): SiteRows => ({
  hits: [...record.hits],
  infected: [...record.infected],
  operands: [...record.operands],
  outcomes: [...record.outcomes],
});

const digestOf = (text: string): string =>
  String.slice(0, DIGEST_LENGTH)(new Bun.CryptoHasher("sha1").update(text).digest("hex"));

const show = (value: unknown): ShownOperand => {
  if (value === null) {
    return ["null", "null"];
  }
  if (typeof value === "object" || typeof value === "function") {
    return [typeof value];
  }
  if (typeof value === "string") {
    const characters = globalThis.Array.from(value);
    if (characters.length > LONGEST_TEXT) {
      return ["string", Array.join(characters.slice(0, KEPT_TEXT), ""), digestOf(value)];
    }
  }
  return [typeof value, Object.is(value, -0) ? "-0" : globalThis.String(value)];
};

const flattened = (histories: ReadonlyArray<HistoryRecord>): Int32Array =>
  Int32Array.from(Array.flatMap(histories, ({ changed }) => [changed.size, ...changed]));

export const createRecording = (probes: ReadonlySet<number>): Recording => {
  const background = emptyRecord();
  let test = emptyRecord();
  let current = background;
  let calls = 0;
  let outside = new Set<number>();
  let histories: Array<HistoryRecord> = [];
  let open: HistoryRecord | undefined;
  const sites = mutationSwitch({
    active: null,
    hit(id) {
      current.hits.add(id);
      if (current !== background && !probes.has(id)) {
        calls += 1;
      }
    },
    infect(id) {
      current.infected.add(id);
      if (current !== background) {
        (open?.changed ?? outside).add(id);
      }
    },
    operand(id, a, b) {
      if (current !== background && !current.operands.has(id)) {
        current.operands.set(id, [show(a), show(b)]);
      }
    },
    outcome(id, value) {
      const seen = current.outcomes.get(id) ?? [false, false];
      seen[value ? 0 : 1] = true;
      current.outcomes.set(id, seen);
    },
  });
  return {
    sites,
    begin() {
      test = emptyRecord();
      current = test;
      calls = 0;
      outside = new Set();
      histories = [];
      open = undefined;
    },
    end() {
      current = background;
      return calls;
    },
    spun: () => false,
    began() {
      open = { changed: new Set(), from: calls, calls: 0, observed: "", isJudged: false };
    },
    ended(observed, isJudged) {
      if (open !== undefined) {
        histories.push({ ...open, calls: calls - open.from, observed, isJudged });
        open = undefined;
      }
    },
    ofTest: () => rowsOf(test),
    ofHistories: () => ({
      outside: Int32Array.from(outside),
      histories: Array.every(histories, ({ isJudged }) => isJudged)
        ? {
            changed: flattened(histories),
            calls: Int32Array.from(histories, (history) => history.calls),
            observed: Array.map(histories, ({ observed }) => observed),
          }
        : undefined,
    }),
    ofBackground: () => rowsOf(background),
  };
};
