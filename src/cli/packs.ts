import { Array, Option } from "effect";
import type { CheckContextOptions } from "../context/index.ts";
import type {
  DeadCodePack,
  E2ePack,
  IoWallsPack,
  Pack,
  ProsePack,
  StarshipConfig,
  TsconfigPack,
} from "../core/index.ts";
import { DEFAULT_MAX_STATEMENT_CHARS, packLayers } from "../core/index.ts";
import type { OracleLockOptions } from "../oracle/lock.ts";
import { DEFAULT_ORACLE_LOCK_FILE } from "../oracle/lock.ts";
import { DEFAULT_PAPERCUTS_FILE } from "../papercut/index.ts";
import { DEFAULT_SUNSETS_FILE } from "../sunset/index.ts";

type CheckPlan = {
  readonly sunsets: string | undefined;
  readonly papercuts: string | undefined;
  readonly context: CheckContextOptions | undefined;
  readonly boundaries: boolean;
  readonly tsconfig: TsconfigPack | undefined;
  readonly prose: ProsePack | undefined;
  readonly deadCode: DeadCodePack | undefined;
  readonly e2e: E2ePack | undefined;
};

const DEFAULT_CHECK_PLAN: CheckPlan = {
  sunsets: DEFAULT_SUNSETS_FILE,
  papercuts: DEFAULT_PAPERCUTS_FILE,
  context: {},
  boundaries: false,
  tsconfig: undefined,
  prose: undefined,
  deadCode: undefined,
  e2e: undefined,
};

type PackOf<Tag extends Pack["pack"]> = Extract<Pack, { readonly pack: Tag }>;

function packOf<Tag extends Pack["pack"]>(
  config: StarshipConfig,
  tag: Tag,
): PackOf<Tag> | undefined {
  return Option.getOrUndefined(
    Array.findFirst(config.packs, (pack): pack is PackOf<Tag> => pack.pack === tag),
  );
}

export function checkPlan(config: StarshipConfig | undefined): CheckPlan {
  if (config === undefined) {
    return DEFAULT_CHECK_PLAN;
  }
  const layers = packLayers(config);
  const sunsets = packOf(config, "sunsets");
  const papercuts = packOf(config, "papercuts");
  const context = packOf(config, "context");
  return {
    sunsets: sunsets === undefined ? undefined : (sunsets.file ?? DEFAULT_SUNSETS_FILE),
    papercuts: papercuts === undefined ? undefined : (papercuts.file ?? DEFAULT_PAPERCUTS_FILE),
    context:
      context === undefined
        ? undefined
        : {
            agentsMaxLines: context.agentsMaxLines,
            contextMapMaxLines: context.contextMapMaxLines,
            domainGlossaryMaxLines: context.domainGlossaryMaxLines,
            allowMarkdown: context.allowMarkdown,
          },
    boundaries: layers.boundaries !== undefined,
    tsconfig: layers.tsconfig,
    prose: layers.prose,
    deadCode: layers.deadCode,
    e2e: packOf(config, "e2e"),
  };
}

export function declaresEffect(config: StarshipConfig | undefined): boolean {
  return config !== undefined && packOf(config, "effect") !== undefined;
}

export function declaresOracle(config: StarshipConfig | undefined): boolean {
  return config !== undefined && packOf(config, "oracle") !== undefined;
}

export function ioWallsOf(config: StarshipConfig): IoWallsPack | undefined {
  return packOf(config, "ioWalls");
}

export function sunsetsFileOf(config: StarshipConfig | undefined): string | undefined {
  return config === undefined ? undefined : checkPlan(config).sunsets;
}

export function sqlitePackagesOf(config: StarshipConfig): ReadonlyArray<string> {
  return packOf(config, "oracle")?.allowEmbeddedSqlite ?? [];
}

export function maxStatementCharsOf(config: StarshipConfig): number | undefined {
  const cap = packOf(config, "oracle")?.maxStatementChars ?? DEFAULT_MAX_STATEMENT_CHARS;
  return cap === false ? undefined : cap;
}

export function oracleLockOf(config: StarshipConfig | undefined): OracleLockOptions | undefined {
  const oracle = config === undefined ? undefined : packOf(config, "oracle");
  const lock = oracle?.lock ?? {};
  return oracle === undefined || lock === false
    ? undefined
    : { file: lock.file ?? DEFAULT_ORACLE_LOCK_FILE, exclude: lock.exclude ?? [] };
}
