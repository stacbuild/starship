import { Option, Result, Schema } from "effect";
import { describeError, pumpLines } from "../gaps-process.ts";
import type { EngineBuild } from "./build.ts";
import { oracleEngine } from "./build.ts";
import type { PackageCheck } from "./checks.ts";
import { checksText } from "./checks.ts";
import { NOT_FOR_ENGINE, STALE_ENGINE } from "./hand-over.ts";

export type EngineReply =
  | {
      readonly kind: "ended";
      readonly code: number;
      readonly stdout: string;
      readonly stderr: string;
    }
  | { readonly kind: "left to Node"; readonly note: string | undefined };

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
});

type Exit = { readonly code: number; readonly problem: string };

const COLLECTOR = { BUN_JSC_numberOfGCMarkers: "1", BUN_JSC_useConcurrentGC: "0" };

const decodeEnded = Schema.decodeUnknownOption(Schema.fromJsonString(EndedCheck));

const askEngine = async (
  { build, checks, env }: EngineRun,
  engine: string,
  onEnded: (ended: typeof EndedCheck.Type) => void,
): Promise<Exit> => {
  const child = Bun.spawn([engine], {
    cwd: build.root,
    env: { ...env, ...COLLECTOR, BUN: process.execPath },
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
    return { code: await child.exited, problem: problem.trim() };
  } finally {
    untrack();
  }
};

const leftToNode = (reason?: string): EngineReply => ({
  kind: "left to Node",
  note:
    reason === undefined
      ? undefined
      : `oracle-gaps: note not for this engine, so Node runs the check: ${reason}`,
});

export const runOnEngine = (run: EngineRun): ReadonlyArray<Promise<EngineReply>> => {
  const { build, checks } = run;
  const replies = checks.map(() => Promise.withResolvers<EngineReply>());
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
    const { code, problem } = await askEngine(
      { ...run, checks: checks.filter((_, check) => open.has(check)) },
      engine,
      (ended) => {
        const check = asked[ended.check] ?? -1;
        if (ended.code === STALE_ENGINE && !isRebuilt) {
          missing.add(ended.stderr);
        } else if (ended.code === STALE_ENGINE || ended.code === NOT_FOR_ENGINE) {
          settle(check, leftToNode(ended.stderr));
        } else {
          const { code: exitCode, stdout, stderr } = ended;
          settle(check, { kind: "ended", code: exitCode, stdout, stderr });
        }
      },
    );
    if (build.signals.received() !== undefined) {
      settleOpen({ kind: "ended", code, stdout: "", stderr: "" });
    } else if (missing.size === 0 && open.size > 0) {
      build.tell(
        `the Bun engine stopped with exit code ${code}, so Node runs the rest: ${problem}`,
      );
      settleOpen(leftToNode());
    }
    for (const reason of missing) {
      build.tell(`${reason}, so the engine is built again`);
    }
  };

  const ask = async (): Promise<void> => {
    for (const isRebuilt of [false, true]) {
      if (open.size > 0) {
        const engine = await oracleEngine(build, isRebuilt);
        if (Result.isFailure(engine)) {
          throw new Error(
            `the Bun engine did not build, so Node runs this check: ${engine.failure}`,
          );
        }
        await askOnce(engine.success, isRebuilt);
      }
    }
  };

  ask().catch((error: unknown) => {
    if (build.signals.received() === undefined) {
      build.tell(describeError(error));
    }
    settleOpen(leftToNode());
  });
  return replies.map(({ promise }) => promise);
};
