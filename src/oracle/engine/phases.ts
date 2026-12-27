import type { PhaseSeconds, TimedPhase } from "../timings.ts";

type Phases = {
  readonly enter: (phase: TimedPhase) => () => void;
  readonly during: <Value>(phase: TimedPhase, work: Promise<Value>) => Promise<Value>;
  readonly seconds: () => PhaseSeconds;
};

type Clocked = { ms: number; since: number; entered: number };

const newClock = (): Clocked => ({ ms: 0, since: 0, entered: 0 });

export const createPhases = (now: () => number = performance.now.bind(performance)): Phases => {
  const began = now();
  const clocks: Readonly<Record<TimedPhase, Clocked>> = {
    planning: newClock(),
    owners: newClock(),
    typecheck: newClock(),
    bundling: newClock(),
    baselines: newClock(),
    mutants: newClock(),
    schemaMistakes: newClock(),
  };

  const secondsOf = (phase: TimedPhase): number => {
    const { ms, since, entered } = clocks[phase];
    return (entered > 0 ? ms + now() - since : ms) / 1000;
  };

  const enter: Phases["enter"] = (phase) => {
    const clock = clocks[phase];
    if (clock.entered === 0) {
      clock.since = now();
    }
    clock.entered += 1;
    return () => {
      clock.entered -= 1;
      if (clock.entered === 0) {
        clock.ms += now() - clock.since;
      }
    };
  };

  return {
    enter,
    during: async (phase, work) => {
      const leave = enter(phase);
      try {
        return await work;
      } finally {
        leave();
      }
    },
    seconds: () => ({
      planning: secondsOf("planning"),
      owners: secondsOf("owners"),
      typecheck: secondsOf("typecheck"),
      bundling: secondsOf("bundling"),
      baselines: secondsOf("baselines"),
      mutants: secondsOf("mutants"),
      schemaMistakes: secondsOf("schemaMistakes"),
      total: (now() - began) / 1000,
    }),
  };
};
