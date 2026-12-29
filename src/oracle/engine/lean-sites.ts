import type { InstrumentedSites } from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";
import type { LeanSites } from "./sites.ts";

export function createLeanSites(): LeanSites {
  let active: number | null = null;
  let counting = false;
  let touched = false;
  let calls = 0;
  let limit = Infinity;
  let uncounted: ReadonlySet<number> | undefined;
  let shortCircuited: number | undefined;
  let callRuns = new Map<string, Array<boolean>>();
  const noArguments: ReadonlyArray<never> = Object.freeze([]);

  const spin = (): never => {
    limit = -1;
    throw new Error("oracle-gaps: the copy's call budget ran out (a loop that never ends)");
  };

  const count = (id: number): void => {
    if (counting && (uncounted === undefined || !uncounted.has(id))) {
      calls += 1;
    }
    if (id === active) {
      touched = true;
    }
    if (calls > limit) {
      spin();
    }
  };

  const wasSkipped = (inner: number | string | undefined): boolean =>
    typeof inner === "string"
      ? callRuns.get(inner)?.pop() === false
      : inner !== undefined && shortCircuited === inner;

  const sites: InstrumentedSites = {
    m(id) {
      count(id);
      return id === active;
    },
    v: (value) => value,
    cmp(id, a, b, operator) {
      count(id);
      if (id === active) {
        switch (operator) {
          case "===":
            return a !== b;
          case "!==":
            return a === b;
          case "<":
            return a <= b;
          case "<=":
            return a < b;
          case ">":
            return a >= b;
          default:
            return a > b;
        }
      }
      switch (operator) {
        case "===":
          return a === b;
        case "!==":
          return a !== b;
        case "<":
          return a < b;
        case "<=":
          return a <= b;
        case ">":
          return a > b;
        default:
          return a >= b;
      }
    },
    not(id, value) {
      count(id);
      return id === active ? value : Boolean(value) === false;
    },
    b(id, value) {
      count(id);
      return id === active ? !value : value;
    },
    chain(id, value, inner) {
      count(id);
      const skipped = wasSkipped(inner);
      shortCircuited = undefined;
      if (value !== undefined && value !== null) {
        return value;
      }
      shortCircuited = id;
      if (!skipped && id === active) {
        throw new TypeError(`Cannot read properties of ${value}`);
      }
      return value;
    },
    open(key) {
      const runs = callRuns.get(key);
      if (runs === undefined) {
        callRuns.set(key, [false]);
      } else {
        runs.push(false);
      }
    },
    ran(key) {
      const runs = callRuns.get(key);
      if (runs !== undefined && runs.length > 0) {
        runs[runs.length - 1] = true;
      }
      return noArguments;
    },
    cond(whenTrue, whenFalse, value) {
      count(whenTrue);
      count(whenFalse);
      if (active === whenTrue) {
        return true;
      }
      return active === whenFalse ? false : value;
    },
  };

  return {
    sites,
    begin() {
      counting = true;
      touched = false;
      calls = 0;
    },
    end() {
      counting = false;
      return calls;
    },
    spun: () => limit === -1,
    touchedMutant: () => touched,
    reset(mutant, budget, probes) {
      active = mutant;
      counting = false;
      calls = 0;
      limit = budget;
      uncounted = probes.size > 0 ? probes : undefined;
      shortCircuited = undefined;
      callRuns = new Map();
    },
  };
}
