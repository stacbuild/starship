import { Array, Function, Option, Schema } from "effect";
import {
  databaseSnippet,
  dbUsers,
  isApp,
  isShell,
  jsonString,
  leaves,
  oracleOwners,
  productKind,
  quoted,
  uiSnippet,
  uiWorkspaces,
  usesEffect,
} from "./ladder-signals.ts";
import type { Facts, RepoSignals, SignalWorkspace } from "./ladder-signals.ts";
import { packLayers } from "./layers.ts";
import type { PyramidLayer, RungConfig } from "./objective.ts";
import { DEFAULT_MAX_STATEMENT_CHARS } from "./packs.ts";
import type { EffectPack, OraclePack } from "./packs.ts";
import { STRICT_KINDS } from "./schema.ts";
import type { StarshipConfig } from "./starship.ts";

export type { RepoSignals, SignalWorkspace };

export const RungId = Schema.Literals([
  "sunsets",
  "papercuts",
  "kinds",
  "ui",
  "database",
  "ambientEnv",
  "tsconfig",
  "lintBugs",
  "lintStyle",
  "deadCode",
  "testing",
  "effect",
  "effect-transport",
  "fileSize",
  "thinShell",
  "oracle",
  "oracle-first-law",
  "oracle-strict",
  "oracle-lock",
  "oracle-law-hygiene",
  "e2e",
  "prose",
  "context",
]);

export type RungId = typeof RungId.Type;

export type RungObjectiveInput = {
  readonly rung: RungId;
  readonly layer: PyramidLayer;
  readonly why: string;
  readonly config?: RungConfig;
  readonly install?: string;
  readonly skill: string;
  readonly verify: string;
};

export type RungStates = {
  readonly on: ReadonlyArray<RungId>;
  readonly missing: ReadonlyArray<RungId>;
  readonly skipped: ReadonlyArray<{ readonly rung: RungId; readonly reason: string }>;
};

type Edit = Omit<RungConfig, "file">;

type Rung = {
  readonly id: RungId;
  readonly layer: PyramidLayer;
  readonly why: string;
  readonly skill: string;
  readonly verify: string;
  readonly on: (facts: Facts) => boolean;
  readonly applies?: { readonly when: (facts: Facts) => boolean; readonly reason: string };
  readonly edit?: (facts: Facts) => Edit | undefined;
  readonly install?: (facts: Facts) => string | undefined;
};

const tagged =
  (tag: string) =>
  ({ tags }: Facts): boolean =>
    tags.includes(tag);

const inPacks = (snippet: string) => (): Edit => ({ at: "packs", snippet });

const inOracle = (snippet: string) => (): Edit => ({
  at: "pack-options",
  target: "oracle",
  snippet,
});

const LINT = "starship lint";

const RUNGS: ReadonlyArray<Rung> = [
  {
    id: "sunsets",
    layer: "inputs",
    why: "Every deliberate temporary exception needs a sunsets.yaml entry with a retirement trigger before any rule tightens.",
    skill: "sunsets",
    verify: "starship check --only ledgers",
    on: tagged("sunsets"),
    edit: inPacks("Starship.sunsets(),"),
  },
  {
    id: "papercuts",
    layer: "inputs",
    why: "Agents record unexpected repository friction in papercuts.yaml instead of building silent workarounds.",
    skill: "log-papercut",
    verify: "starship check --only ledgers",
    on: tagged("papercuts"),
    edit: inPacks("Starship.papercuts(),"),
  },
  {
    id: "kinds",
    layer: "architecture",
    why: "Every workspace is tooling, so the kind matrix allows any dependency: declare real kinds from the bottom of the graph up.",
    skill: "starship-architecture",
    verify: "starship check --only dag",
    on: ({ signals }) => Array.some(signals.workspaces, productKind),
    applies: {
      when: ({ signals }) => signals.workspaces.length > 1,
      reason: "the repository has one workspace",
    },
    edit: (facts) => ({
      at: "workspaces",
      snippet: Array.join(
        Array.map(leaves(facts), ({ name }) => `${jsonString(name)}: { kind: "shared" },`),
        "\n",
      ),
    }),
  },
  {
    id: "ui",
    layer: "architecture",
    why: "A ui workspace with server files but no ui declaration has no server boundary, so none of those files may import a server package.",
    skill: "starship-architecture",
    verify: "starship check --only dag",
    on: (facts) =>
      uiWorkspaces(facts).length > 0 && Array.every(uiWorkspaces(facts), ({ ui }) => ui),
    applies: {
      when: (facts) => uiWorkspaces(facts).length > 0,
      reason: "no ui workspace depends on a UI framework with server paths",
    },
    edit: (facts) => ({ at: "workspaces", snippet: uiSnippet(facts) }),
  },
  {
    id: "database",
    layer: "architecture",
    why: "A workspace talks to a database without Starship.database(), so nothing keeps each table with one owner.",
    skill: "starship-architecture",
    verify: "starship check --only dag",
    on: tagged("database"),
    applies: {
      when: (facts) => dbUsers(facts).length > 0,
      reason: "no workspace depends on a database client",
    },
    edit: (facts) => ({ at: "packs", snippet: databaseSnippet(facts) }),
  },
  {
    id: "ambientEnv",
    layer: "architecture",
    why: "Product code can read process.env anywhere: keep ambient configuration in services, ui packages, and tooling.",
    skill: "starship-effect",
    verify: LINT,
    on: tagged("ambientEnv"),
    applies: {
      when: ({ signals }) => Array.some(signals.workspaces, productKind),
      reason: "every workspace is tooling",
    },
    edit: inPacks('Starship.ambientEnv({ allow: [{ kind: ["service", "ui", "tooling"] }] }),'),
  },
  {
    id: "tsconfig",
    layer: "static",
    why: "Every tsconfig must resolve and keep the strict compiler floor.",
    skill: "starship-architecture",
    verify: "starship check --only tsconfig",
    on: ({ layers }) => layers.tsconfig !== undefined,
    edit: inPacks("Starship.tsconfig(),"),
  },
  {
    id: "lintBugs",
    layer: "static",
    why: "The bug lint rules catch unsafe casts, floating promises, and correctness mistakes.",
    skill: "starship-architecture",
    verify: LINT,
    on: ({ layers }) => layers.lintBugs !== undefined,
    edit: inPacks("Starship.lintBugs(),"),
  },
  {
    id: "lintStyle",
    layer: "static",
    why: "The style lint rules keep file names, imports, and idioms consistent.",
    skill: "starship-architecture",
    verify: LINT,
    on: ({ layers }) => layers.lintStyle !== undefined,
    edit: inPacks("Starship.lintStyle(),"),
  },
  {
    id: "deadCode",
    layer: "static",
    why: "Dead files and unused exports hide what the code really depends on.",
    skill: "starship-architecture",
    verify: "starship check --only deadcode",
    on: ({ layers }) => layers.deadCode !== undefined,
    edit: inPacks("Starship.deadCode(),"),
  },
  {
    id: "testing",
    layer: "specs",
    why: "Tests stay honest: no module mocks, real timers, snapshots, or skipped tests.",
    skill: "starship-architecture",
    verify: LINT,
    on: ({ layers }) => layers.testing !== undefined,
    edit: inPacks("Starship.testing(),"),
  },
  {
    id: "effect",
    layer: "architecture",
    why: "The repository uses Effect: run Effects only in hosts and keep services inferred.",
    skill: "starship-effect",
    verify: LINT,
    on: tagged("effect"),
    applies: { when: usesEffect, reason: "no package.json lists effect" },
    edit: inPacks("Starship.effect(),"),
  },
  {
    id: "effect-transport",
    layer: "architecture",
    why: "Vendor packages still reach HTTP transports directly instead of through an Effect service.",
    skill: "starship-effect",
    verify: LINT,
    on: ({ effect }) => effect !== undefined && effect.banVendorTransport !== false,
    applies: {
      when: (facts) =>
        usesEffect(facts) && Array.some(facts.signals.workspaces, ({ kind }) => kind === "vendor"),
      reason: "no vendor workspace, or no Effect",
    },
    edit: () => ({ at: "pack-options", target: "effect", snippet: "banVendorTransport: true," }),
  },
  {
    id: "fileSize",
    layer: "static",
    why: "Large files mix concerns: cap lines of code per file just above today's largest file.",
    skill: "starship-architecture",
    verify: LINT,
    on: tagged("fileSize"),
    edit: ({ signals }) => ({
      at: "packs",
      snippet: `Starship.fileSize({ budgets: [{ max: ${Math.max(50, Math.ceil(signals.maxCodeLines / 50) * 50)}, paths: ["**/src/**"] }] }),`,
    }),
  },
  {
    id: "thinShell",
    layer: "static",
    why: "No oracle owns service or ui code: cap its complexity so decisions move into packages where one does.",
    skill: "starship-architecture",
    verify: LINT,
    on: tagged("thinShell"),
    applies: {
      when: ({ signals }) => Array.some(signals.workspaces, isShell),
      reason: "no workspace is kind service or ui",
    },
    edit: inPacks("Starship.thinShell(),"),
  },
  {
    id: "oracle",
    layer: "specs",
    why: "Domain rules belong in oracle laws that a gap check holds against every mutant.",
    skill: "oracles-setup",
    verify: "starship oracle",
    on: tagged("oracle"),
    edit: inPacks("Starship.oracle(),"),
    install: ({ signals }) => signals.oracleInstall,
  },
  {
    id: "oracle-first-law",
    layer: "specs",
    why: "No oracle file exists yet: explore one pure domain or shared module and write its first law.",
    skill: "oracles-explore",
    verify: "starship oracle",
    on: (facts) => oracleOwners(facts).length > 0,
  },
  {
    id: "oracle-strict",
    layer: "specs",
    why: "No package is strict-owned, so code no oracle owns passes the gap check.",
    skill: "oracles-design",
    verify: "starship oracle",
    on: ({ oracle, signals }) =>
      oracle !== undefined &&
      ((oracle.strict ?? []).length > 0 ||
        Array.some(
          signals.workspaces,
          ({ kind }) => kind !== undefined && STRICT_KINDS.includes(kind),
        )),
    edit: (facts) => ({
      at: "pack-options",
      target: "oracle",
      snippet: `strict: [{ packages: [${quoted(Array.map(oracleOwners(facts), ({ name }) => name))}] }],`,
    }),
  },
  {
    id: "oracle-lock",
    layer: "specs",
    why: "Oracle laws can change without review until oracles.lock records the approved ones.",
    skill: "oracles-review",
    verify: "starship check --only lock",
    on: ({ oracle }) => oracle !== undefined && oracle.lock !== false,
    edit: inOracle("lock: {},"),
  },
  {
    id: "oracle-law-hygiene",
    layer: "specs",
    why: "Law statements stay short and their authority never claims a person's approval.",
    skill: "oracles-design",
    verify: LINT,
    on: ({ oracle }) =>
      oracle !== undefined &&
      oracle.maxStatementChars !== false &&
      oracle.banFakeAttribution !== false,
    edit: inOracle(`maxStatementChars: ${DEFAULT_MAX_STATEMENT_CHARS}, banFakeAttribution: true,`),
  },
  {
    id: "e2e",
    layer: "specs",
    why: "A service or an app ui workspace needs black-box E2E tests with Starship.e2e() (or an explicit disabled opt-out), so real journeys run without retries or internal imports.",
    skill: "starship-architecture",
    verify: "starship check --only e2e",
    on: tagged("e2e"),
    applies: {
      when: ({ signals }) =>
        Array.some(signals.workspaces, ({ e2e }) => e2e) || Array.some(signals.workspaces, isApp),
      reason: "no E2E workspace and no service or app ui workspace",
    },
    edit: ({ signals }) => {
      const e2eWorkspaces = Array.filter(signals.workspaces, ({ e2e }) => e2e);
      return e2eWorkspaces.length === 0
        ? undefined
        : {
            at: "packs",
            snippet: `Starship.e2e({ workspaces: [${quoted(
              Array.map(e2eWorkspaces, ({ name }) => name),
            )}], coverage: false }),`,
          };
    },
  },
  {
    id: "prose",
    layer: "context",
    why: "Docs and comments drift into em-dashes, chat residue, and prose comments.",
    skill: "writing",
    verify: "starship check --only prose",
    on: ({ layers }) => layers.prose !== undefined,
    edit: inPacks("Starship.prose(),"),
  },
  {
    id: "context",
    layer: "context",
    why: "Agents need AGENTS.md, CONTEXT-MAP.md, a root GLOSSARY.md, and a GLOSSARY.md per domain, all within their line caps.",
    skill: "writing",
    verify: "starship check --only context",
    on: tagged("context"),
    edit: inPacks("Starship.context(),"),
  },
];

function factsOf(config: StarshipConfig, signals: RepoSignals): Facts {
  return {
    tags: Array.map(config.packs, ({ pack }) => pack),
    layers: packLayers(config),
    effect: Option.getOrUndefined(
      Array.findFirst(config.packs, (pack): pack is EffectPack => pack.pack === "effect"),
    ),
    oracle: Option.getOrUndefined(
      Array.findFirst(config.packs, (pack): pack is OraclePack => pack.pack === "oracle"),
    ),
    signals,
  };
}

const missing = (rung: Rung, facts: Facts): boolean =>
  !rung.on(facts) && (rung.applies === undefined || rung.applies.when(facts));

export const rungStates: {
  (signals: RepoSignals): (config: StarshipConfig) => RungStates;
  (config: StarshipConfig, signals: RepoSignals): RungStates;
} = Function.dual(2, (config: StarshipConfig, signals: RepoSignals): RungStates => {
  const facts = factsOf(config, signals);
  return {
    on: Array.flatMap(RUNGS, ({ id, on }) => (on(facts) ? [id] : [])),
    missing: Array.flatMap(RUNGS, (rung) => (missing(rung, facts) ? [rung.id] : [])),
    skipped: Array.flatMap(RUNGS, ({ id, on, applies }) =>
      applies === undefined || on(facts) || applies.when(facts)
        ? []
        : [{ rung: id, reason: applies.reason }],
    ),
  };
});

type RungDraft = { -readonly [Key in keyof RungObjectiveInput]: RungObjectiveInput[Key] };

function objectiveOf(rung: Rung, facts: Facts): RungObjectiveInput {
  const draft: RungDraft = {
    rung: rung.id,
    layer: rung.layer,
    why: rung.why,
    skill: rung.skill,
    verify: rung.verify,
  };
  const install = rung.install?.(facts);
  const edit = rung.edit?.(facts);
  if (edit !== undefined) {
    draft.config = { file: "starship.config.ts", ...edit };
  }
  if (install !== undefined) {
    draft.install = install;
  }
  return draft;
}

export const nextRung: {
  (signals: RepoSignals): (config: StarshipConfig) => RungObjectiveInput | undefined;
  (config: StarshipConfig, signals: RepoSignals): RungObjectiveInput | undefined;
} = Function.dual(
  2,
  (config: StarshipConfig, signals: RepoSignals): RungObjectiveInput | undefined => {
    const facts = factsOf(config, signals);
    const rung = Option.getOrUndefined(
      Array.findFirst(RUNGS, (candidate) => missing(candidate, facts)),
    );
    return rung === undefined ? undefined : objectiveOf(rung, facts);
  },
);
