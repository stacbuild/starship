import type { ShownOperand, TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import mutationSwitch from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";
import type { CopySites } from "./sites.ts";

type SiteRecord = {
  readonly hits: Set<number>;
  readonly infected: Set<number>;
  readonly operands: Map<number, readonly [ShownOperand, ShownOperand]>;
  readonly outcomes: Map<number, [whenTrue: boolean, whenFalse: boolean]>;
};

type SiteRows = Required<Pick<TestRow, "hits" | "infected" | "operands" | "outcomes">>;

export type Recording = CopySites & {
  readonly ofTest: () => SiteRows;
  readonly ofBackground: () => SiteRows;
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
  new Bun.CryptoHasher("sha1").update(text).digest("hex").slice(0, DIGEST_LENGTH);

const show = (value: unknown): ShownOperand => {
  if (value === null) {
    return ["null", "null"];
  }
  if (typeof value === "object" || typeof value === "function") {
    return [typeof value];
  }
  if (typeof value === "string") {
    const characters = Array.from(value);
    if (characters.length > LONGEST_TEXT) {
      return ["string", characters.slice(0, KEPT_TEXT).join(""), digestOf(value)];
    }
  }
  return [typeof value, Object.is(value, -0) ? "-0" : String(value)];
};

export const createRecording = (probes: ReadonlySet<number>): Recording => {
  const background = emptyRecord();
  let test = emptyRecord();
  let current = background;
  let calls = 0;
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
    },
    end() {
      current = background;
      return calls;
    },
    spun: () => false,
    ofTest: () => rowsOf(test),
    ofBackground: () => rowsOf(background),
  };
};
