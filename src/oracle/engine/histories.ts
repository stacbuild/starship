import { Function, Schema } from "effect";
import { enterHistoryObservations } from "./observing.ts";
import { enterHistoryRandomness } from "./randomness.ts";
import { enterHistoryNames } from "./rendering.ts";

export type HistoryCheck = () => Promise<void>;

export type HistoryFollower = {
  readonly began: () => void;
  readonly ended: (observed: string, isJudged: boolean) => void;
};

type Following = { index: number; readonly follower: HistoryFollower | undefined };

class EnoughHistories extends Schema.TaggedError<
  EnoughHistories,
  { readonly brand: unique symbol }
>()("EnoughHistories", {}) {}

type Hook = {
  run: number;
  collect: ((check: HistoryCheck) => void) | undefined;
  begin: () => void;
  end: (reached: ReadonlySet<string> | undefined) => void;
};

const hook: Hook = {
  run: 0,
  collect: undefined,
  begin: () => undefined,
  end: () => undefined,
};

let following: Following | undefined;
let leave: ((isJudged: boolean) => void) | undefined;

const begin = (): void => {
  if (following === undefined) {
    return;
  }
  following.index += 1;
  const { index, follower } = following;
  const leaveObservations = enterHistoryObservations();
  const leaveRandomness = enterHistoryRandomness(index);
  const leaveNames = enterHistoryNames();
  follower?.began();
  leave = (isJudged) => {
    leave = undefined;
    const observed = leaveObservations();
    leaveRandomness();
    leaveNames();
    follower?.ended(observed, isJudged);
  };
};

export const installHistories = (): void => {
  hook.begin = begin;
  hook.end = (reached) => {
    leave?.(reached !== undefined);
  };
  Reflect.set(globalThis, "__oracleHistories", hook);
};

export const startRun = (): void => {
  hook.run += 1;
};

export const followHistories: {
  (follower?: HistoryFollower): (from?: number) => void;
  (from?: number, follower?: HistoryFollower): void;
} = Function.dual(
  (args) => typeof args[0] === "number",
  (from: number = 0, follower?: HistoryFollower): void => {
    leave = undefined;
    following = { index: from, follower };
  },
);

export const stopFollowing = (): void => {
  leave = undefined;
  following = undefined;
};

export const collectHistories: {
  (
    run: () => PromiseLike<void> | void,
  ): (
    atMost: number,
  ) => Promise<{ readonly checks: ReadonlyArray<HistoryCheck>; readonly isAll: boolean }>;
  (
    atMost: number,
    run: () => PromiseLike<void> | void,
  ): Promise<{ readonly checks: ReadonlyArray<HistoryCheck>; readonly isAll: boolean }>;
} = Function.dual(
  2,
  async (
    atMost: number,
    run: () => PromiseLike<void> | void,
  ): Promise<{ readonly checks: ReadonlyArray<HistoryCheck>; readonly isAll: boolean }> => {
    const checks: Array<HistoryCheck> = [];
    hook.collect = (check) => {
      checks.push(check);
      if (checks.length > atMost) {
        throw EnoughHistories.make({});
      }
    };
    try {
      await run();
      return { checks, isAll: true };
    } catch (error) {
      if (checks.length <= atMost) {
        throw error;
      }
      return { checks, isAll: false };
    } finally {
      hook.collect = undefined;
    }
  },
);
