import { Array, Option, Result, Schema, String } from "effect";
import { describeError, pumpLines } from "../streams.ts";
import { EngineTimings } from "../timings.ts";
import type { EngineBuild } from "./build.ts";
import { builtAt, oracleEngine } from "./build.ts";
import type { PackageCheck } from "./checks.ts";
import { checksText } from "./checks.ts";
import { STALE_ENGINE } from "./stale-engine.ts";
import { compilesInBackground } from "./workers.ts";

export type EngineReply =
  | {
      readonly kind: "ended";
      readonly code: number;
      readonly stdout: string;
      readonly stderr: string;
      readonly inputs?: ReadonlyArray<string> | undefined;
      readonly fileReads?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
      readonly timings?: EngineTimings | undefined;
    }
  | { readonly kind: "failed"; readonly problem: string };

type EngineRun = {
  readonly build: EngineBuild;
  readonly checks: ReadonlyArray<PackageCheck>;
  readonly env: Readonly<Record<string, string | undefined>>;
};

const EndedCheck = Schema.Struct({
  check: Schema.Int,
  code: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
  inputs: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  fileReads: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  timings: Schema.optionalKey(EngineTimings),
});

type Exit = { readonly code: number; readonly problem: string };

const JSC_OPTIONS = {
  BUN_JSC_numberOfGCMarkers: "1",
  BUN_JSC_useConcurrentGC: "0",
  BUN_JSC_jitMemoryReservationSize: "536870912",
};
const OUT_OF_MEMORY = 137;
const EXIT_CODES = { SIGINT: 130, SIGTERM: 143 };

const decodeEnded = Schema.decodeUnknownOption(Schema.fromJsonString(EndedCheck));

const askEngine = async (
  { build, checks, env }: EngineRun,
  engine: string,
  onEnded: (ended: typeof EndedCheck.Type) => void,
): Promise<Exit> => {
  const child = Bun.spawn([build.bun, engine], {
    cwd: build.root,
    env: {
      ...env,
      ...JSC_OPTIONS,
      BUN_JSC_useConcurrentJIT: compilesInBackground(checks) ? "1" : "0",
      BUN: build.bun,
    },
    stdin: new Blob([checksText(checks)]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const untrack = build.signals.track(child);
  try {
    const [problem] = await Promise.all([
      new Response(child.stderr).text(),
      pumpLines(child.stdout, (line) => {
        Option.map(decodeEnded(line), onEnded);
      }),
    ]);
    return { code: await child.exited, problem: String.trim(problem) };
  } finally {
    untrack();
  }
};

const stoppedEarly = ({ code, problem }: Exit): string =>
  Array.join(
    [
      `the Bun engine stopped with exit code ${code} before it finished this check`,
      ...(code === OUT_OF_MEMORY
        ? ["the system ended it, most often for lack of memory: a lower --contexts uses less"]
        : []),
      ...(problem === "" ? [] : [problem]),
    ],
    ": ",
  );

export const runOnEngine = (run: EngineRun): ReadonlyArray<Promise<EngineReply>> => {
  const { build, checks } = run;
  const replies = Array.map(checks, () => Promise.withResolvers<EngineReply>());
  const open = new Set(checks.keys());

  const settle = (check: number, reply: EngineReply): void => {
    open.delete(check);
    replies[check]?.resolve(reply);
  };

  const settleOpen = (reply: EngineReply): void => {
    for (const check of open) {
      settle(check, reply);
    }
  };

  const askOnce = async (engine: string, isRebuilt: boolean): Promise<void> => {
    const asked = [...open];
    const missing = new Set<string>();
    const exit = await askEngine(
      { ...run, checks: Array.filter(checks, (_, check) => open.has(check)) },
      engine,
      (ended) => {
        const check = asked[ended.check] ?? -1;
        const { code, stdout, stderr, inputs, fileReads, timings } = ended;
        if (code !== STALE_ENGINE) {
          settle(check, { kind: "ended", code, stdout, stderr, inputs, fileReads, timings });
        } else if (isRebuilt) {
          settle(check, { kind: "failed", problem: `${stderr}, even after a new build` });
        } else {
          missing.add(stderr);
        }
      },
    );
    if (build.signals.received() === undefined && missing.size === 0) {
      settleOpen({ kind: "failed", problem: stoppedEarly(exit) });
    }
    for (const reason of missing) {
      build.tell(`${reason}, so the engine is built again`);
    }
  };

  const ask = async (): Promise<void> => {
    let staleSince = 0;
    for (const isRebuilt of [false, true]) {
      if (open.size > 0 && build.signals.received() === undefined) {
        const engine = await oracleEngine(build, staleSince);
        if (Result.isFailure(engine)) {
          throw new Error(`the Bun engine did not build: ${engine.failure}`);
        }
        staleSince = builtAt(engine.success);
        await askOnce(engine.success, isRebuilt);
      }
    }
  };

  const settleRest = (problem: string): void => {
    const signal = build.signals.received();
    settleOpen(
      signal === undefined
        ? { kind: "failed", problem }
        : { kind: "ended", code: EXIT_CODES[signal], stdout: "", stderr: "" },
    );
  };

  ask().then(
    () => {
      settleRest("the Bun engine gave no answer for this check");
    },
    (error: unknown) => {
      settleRest(describeError(error));
    },
  );
  return Array.map(replies, ({ promise }) => promise);
};
