import { Array, Function } from "effect";
import { join } from "node:path";
import type { PackageCheck } from "./engine/checks.ts";
import type { EngineReply } from "./engine/run.ts";
import { runOnEngine } from "./engine/run.ts";
import type { Environment } from "./environment.ts";
import type { FileInputs } from "./file-inputs.ts";
import { fileInputsOf } from "./file-inputs.ts";
import { lawClaims } from "./free-riders.ts";
import type { DependencyContext } from "./installed-packages.ts";
import { dependencyContext } from "./installed-packages.ts";
import type { RestoredFile, ResultSource } from "./kept-results.ts";
import { keepFiles, keepResult, restoreFiles, restoreResult, startAfter } from "./kept-results.ts";
import type { OracleCache } from "./oracle-cache.ts";
import { oracleCache } from "./oracle-cache.ts";
import type { PackageInputs } from "./package-inputs.ts";
import { inputsOf } from "./package-inputs.ts";
import { SCHEMA_MISTAKES } from "./schema-mistakes.ts";
import type { SignalRelay } from "./signals.ts";
import { describeError } from "./streams.ts";

export type PreparedCheck = {
  readonly name: string;
  readonly directory: string;
  readonly root: string;
  readonly out: string;
  readonly oracleFiles: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
  readonly args: ReadonlyArray<string>;
  readonly allowsSqlite: boolean;
  readonly isSubset: boolean;
};

export type Answer = {
  readonly reply: EngineReply;
  readonly isReused: boolean;
  readonly keepFiles: () => void;
  readonly keep: () => void;
};

type AnswerSettings = {
  readonly bun: string;
  readonly env: Environment;
  readonly cacheEnv: Environment;
  readonly signals: SignalRelay;
  readonly tell: (line: string) => void;
  readonly isExhaustive: boolean;
  readonly reusesResults: boolean;
};

type Lookup = {
  readonly check: PreparedCheck;
  readonly inputs: PackageInputs | undefined;
  readonly source: ResultSource | undefined;
  readonly missReason: string | undefined;
  readonly files: ReadonlyArray<FileInputs>;
  readonly restored: ReadonlyArray<RestoredFile>;
};

export type Answers = {
  readonly to: (check: PreparedCheck) => Promise<Answer>;
  readonly finish: () => Promise<void>;
};

const UNDECIDING: ReadonlySet<string> = new Set(["--package", "--source", "--out", "--contexts"]);
const ALLOWS_SQLITE = "allowEmbeddedSqlite";
const REUSED: Answer = {
  reply: { kind: "ended", code: 0, stdout: "", stderr: "" },
  isReused: true,
  keepFiles: () => undefined,
  keep: () => undefined,
};
const UNANSWERED: EngineReply = { kind: "failed", problem: "the Bun engine did not start" };

const decidingArgs = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(args, (arg, at) => !UNDECIDING.has(arg) && !UNDECIDING.has(args[at - 1] ?? ""));

const lookUp = async (
  cache: OracleCache,
  check: PreparedCheck,
  settings: AnswerSettings,
  context: DependencyContext,
): Promise<Lookup> => {
  const none = { check, inputs: undefined, source: undefined, files: [], restored: [] };
  if (!settings.reusesResults) {
    return { ...none, missReason: undefined };
  }
  const looked = await inputsOf({
    root: check.root,
    directory: check.directory,
    judged: [...check.oracleFiles, ...check.sources],
    settings: [...decidingArgs(check.args), ...(check.allowsSqlite ? [ALLOWS_SQLITE] : [])],
    env: settings.env,
    context,
  });
  if (looked.kind === "unkeyed") {
    return { ...none, missReason: looked.reason };
  }
  const { inputs } = looked;
  const found = await restoreResult(check, { cache, inputs });
  if (found.kind === "hit") {
    return { ...none, inputs, source: found.source, missReason: undefined };
  }
  const files = check.isSubset ? [] : fileInputsOf({ ...check, inputs });
  const restored = await restoreFiles(files, { cache, root: check.root });
  return { ...none, inputs, missReason: found.reason, files, restored };
};

const tellSource = (lookups: ReadonlyArray<Lookup>, tell: AnswerSettings["tell"]): void => {
  const { length } = Array.filter(lookups, ({ source }) => source === "the remote cache");
  if (length > 0) {
    tell(`took the result of ${length} package(s) from the remote cache`);
  }
};

const tellMisses = (lookups: ReadonlyArray<Lookup>, tell: AnswerSettings["tell"]): void => {
  for (const { check, missReason } of lookups) {
    if (missReason !== undefined) {
      tell(`cache miss for ${check.name}: ${missReason}`);
    }
  }
};

const answerAll = async (
  root: string,
  cache: OracleCache,
  checks: ReadonlyArray<PreparedCheck>,
  settings: AnswerSettings,
): Promise<ReadonlyMap<PreparedCheck, Promise<Answer>>> => {
  const { bun, env, signals, tell, isExhaustive } = settings;
  const startedAt = startAfter(
    Array.map(checks, (check) => join(check.directory, SCHEMA_MISTAKES)),
  );
  const context = dependencyContext([root]);
  const lookups = await Promise.all(
    Array.map(checks, (check) => lookUp(cache, check, settings, context)),
  );
  tellSource(lookups, tell);
  tellMisses(lookups, tell);
  const asked = Array.filter(lookups, ({ source }) => source === undefined);
  const replies = runOnEngine({
    build: { root, bun, cache, signals, tell, context },
    checks: Array.map(
      asked,
      ({
        check: { directory, args, oracleFiles, allowsSqlite, isSubset },
        restored,
      }): PackageCheck => ({
        root,
        directory,
        args,
        oracleFiles,
        laws: lawClaims(directory, oracleFiles),
        kept: Array.map(restored, ({ kept }) => kept),
        isExhaustive,
        isSubset,
        allowsSqlite,
      }),
    ),
    env,
  });
  const answers = new Map(Array.map(checks, (check) => [check, Promise.resolve(REUSED)]));
  for (const [index, { check, inputs, files, restored }] of asked.entries()) {
    const keepsNothing = (what: string, error: unknown): void => {
      tell(`${what} of ${check.directory} is not kept: ${describeError(error)}`);
    };
    const answered = replies[index] ?? Promise.resolve(UNANSWERED);
    answers.set(
      check,
      answered.then((reply) => ({
        reply,
        isReused: false,
        keepFiles: () => {
          if (reply.kind !== "ended" || reply.fileReads === undefined || files.length === 0) {
            return;
          }
          try {
            keepFiles(cache, {
              ...check,
              files,
              reads: reply.fileReads,
              startedAt,
            });
          } catch (error) {
            keepsNothing("the result of an oracle file", error);
          }
        },
        keep: () => {
          if (inputs === undefined || reply.kind !== "ended" || reply.inputs === undefined) {
            return;
          }
          try {
            keepResult(check, {
              cache,
              inputs,
              read: [
                ...reply.inputs,
                ...Array.flatMap(restored, (each) => [...each.inputs.files, ...each.read]),
              ],
              startedAt,
            });
          } catch (error) {
            keepsNothing("the result", error);
          }
        },
      })),
    );
  }
  return answers;
};

export const answerChecks: {
  (settings: AnswerSettings): (checks: ReadonlyArray<PreparedCheck>) => Answers;
  (checks: ReadonlyArray<PreparedCheck>, settings: AnswerSettings): Answers;
} = Function.dual(2, (checks: ReadonlyArray<PreparedCheck>, settings: AnswerSettings): Answers => {
  const groups = new Map<string, Promise<ReadonlyMap<PreparedCheck, Promise<Answer>>>>();
  const caches: Array<OracleCache> = [];
  const answersIn = (root: string): Promise<ReadonlyMap<PreparedCheck, Promise<Answer>>> => {
    const cache = oracleCache({ root, env: settings.cacheEnv, tell: settings.tell });
    caches.push(cache);
    return answerAll(
      root,
      cache,
      Array.filter(checks, (each) => each.root === root),
      settings,
    );
  };
  return {
    to: async (check) => {
      const group = groups.get(check.root) ?? answersIn(check.root);
      groups.set(check.root, group);
      const answers = await group;
      return (
        (await answers.get(check)) ?? {
          reply: UNANSWERED,
          isReused: false,
          keepFiles: () => undefined,
          keep: () => undefined,
        }
      );
    },
    finish: async () => {
      await Promise.all(Array.map(caches, (cache) => cache.finish()));
    },
  };
});
