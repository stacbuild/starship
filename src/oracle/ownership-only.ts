import { Array, Function, Option, Result, Schema, String } from "effect";
import { ENGINE_FILES } from "./engine/engine-files.ts";
import type { OwnershipAnswer, OwnershipQuestion } from "./engine/ownership-answers.ts";
import { OwnershipAnswers, OwnershipQuestions } from "./engine/ownership-answers.ts";
import type { SignalRelay } from "./signals.ts";

type AskSettings = {
  readonly bun: string;
  readonly cwd: string;
  readonly signals: SignalRelay;
};

const encodeQuestions = (questions: ReadonlyArray<OwnershipQuestion>): string =>
  Result.getOrThrow(Schema.encodeResult(OwnershipQuestions)(questions));
const decodeAnswers = Schema.decodeUnknownOption(OwnershipAnswers);

export const askOwnership: {
  (
    arg1: AskSettings,
  ): (questions: ReadonlyArray<OwnershipQuestion>) => Promise<ReadonlyArray<OwnershipAnswer>>;
  (
    questions: ReadonlyArray<OwnershipQuestion>,
    arg1: AskSettings,
  ): Promise<ReadonlyArray<OwnershipAnswer>>;
} = Function.dual(
  2,
  async (
    questions: ReadonlyArray<OwnershipQuestion>,
    { bun, cwd, signals }: AskSettings,
  ): Promise<ReadonlyArray<OwnershipAnswer>> => {
    if (questions.length === 0) {
      return [];
    }
    const child = Bun.spawn([bun, ENGINE_FILES.staticOwnership], {
      cwd,
      env: { ...process.env, BUN_BE_BUN: "1" },
      stdin: new Blob([encodeQuestions(questions)]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const untrack = signals.track(child);
    try {
      const [text, problem] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      const code = await child.exited;
      const answers = Option.getOrElse(decodeAnswers(text), () => []);
      return Array.map(
        questions,
        (_, index) =>
          answers[index] ?? {
            kind: "failed",
            error: `the ownership check stopped with exit code ${code}: ${String.trim(problem)}`,
          },
      );
    } finally {
      untrack();
    }
  },
);
