import { Function } from "effect";
import { refuseCall } from "./refused-calls.ts";

type SuiteFile = { readonly filepath: string };

type TestContext = {
  readonly task: {
    readonly name: string;
    readonly type: "test";
    readonly suite: { readonly name: string; readonly type: "suite" };
    readonly file: SuiteFile;
  };
  readonly signal: AbortSignal;
};

type TestBody = (context: TestContext) => PromiseLike<void> | void;

export type RegisteredTest = {
  readonly suite: string;
  readonly name: string;
  readonly run: TestBody;
  readonly timeout: number;
  readonly skipped: boolean;
};

type Registry = { file: SuiteFile; suite: string; tests: Array<RegisteredTest> };

const registry: Registry = {
  file: { filepath: "" },
  suite: "",
  tests: [],
};

export const enterFile = (filepath: string): void => {
  registry.file = { filepath };
};

export const startFile = (filepath: string): void => {
  enterFile(filepath);
  registry.tests = [];
};

export const registeredTests = (): ReadonlyArray<RegisteredTest> => registry.tests;

export const contextOf: {
  (signal: AbortSignal): (test: RegisteredTest) => TestContext;
  (test: RegisteredTest, signal: AbortSignal): TestContext;
} = Function.dual(2, (test: RegisteredTest, signal: AbortSignal): TestContext => ({
  task: {
    name: test.name,
    type: "test",
    suite: { name: test.suite, type: "suite" },
    file: registry.file,
  },
  signal,
}));

export const describe: {
  (body: () => void): (name: string) => void;
  (name: string, body: () => void): void;
} = Function.dual(2, (name: string, body: () => void): void => {
  registry.suite = name;
  body();
});

type RegisterTest = {
  (run: TestBody, timeout: number): (name: string) => void;
  (name: string, run: TestBody, timeout: number): void;
};

const register = (skipped: boolean): RegisterTest =>
  Function.dual(3, (name: string, run: TestBody, timeout: number): void => {
    registry.tests.push({ suite: registry.suite, name, run, timeout, skipped });
  });

export const it: RegisterTest & { readonly skip: RegisterTest } = Object.assign(register(false), {
  skip: register(true),
});

export const expect = { getState: () => ({ testPath: registry.file.filepath }) };

export const getCurrentSuite = () => ({ file: registry.file });

const useTimers = (): never =>
  refuseCall(
    "uses the fake timers of Vitest (useOracleClock)",
    "Give the code a clock, or run it with runOracleEffect, whose TestClock moves only when the oracle moves it.",
  );

export const vi = { useFakeTimers: useTimers, useRealTimers: useTimers };
