import { Result } from "effect";
import type { EngineBuild } from "./build.ts";
import { oracleEngine } from "./build.ts";
import { NOT_FOR_ENGINE, STALE_ENGINE } from "./hand-over.ts";

type Ended = { readonly code: number | undefined };

export const runOnEngine = async <Run extends Ended>(
  build: EngineBuild,
  run: (engine: string) => Promise<Run>,
): Promise<Run | undefined> => {
  for (const isStale of [false, true]) {
    const engine = await oracleEngine(build, isStale);
    if (Result.isFailure(engine)) {
      if (build.signals.received() === undefined) {
        build.tell(`the Bun engine did not build, so Node runs this check: ${engine.failure}`);
      }
      return undefined;
    }
    const ended = await run(engine.success);
    if (ended.code !== STALE_ENGINE) {
      return ended.code === NOT_FOR_ENGINE || ended.code === undefined ? undefined : ended;
    }
  }
  return undefined;
};
