import { Array, Order, Result, Schema } from "effect";
import type { PackLayers } from "./layers.ts";
import type { EffectPack, OraclePack } from "./packs.ts";
import { SHELL_KINDS } from "./schema.ts";
import type { StarshipKind } from "./schema.ts";

export type SignalWorkspace = {
  readonly name: string;
  readonly kind: StarshipKind | undefined;
  readonly ui: boolean;
  readonly library: boolean;
  readonly dependencies: ReadonlyArray<string>;
  readonly serverPaths: ReadonlyArray<string>;
  readonly e2e: boolean;
  readonly oracleFiles: number;
};

export type RepoSignals = {
  readonly workspaces: ReadonlyArray<SignalWorkspace>;
  readonly rootDependencies: ReadonlyArray<string>;
  readonly maxCodeLines: number;
  readonly oracleInstall: string | undefined;
};

export type Facts = {
  readonly tags: ReadonlyArray<string>;
  readonly layers: PackLayers;
  readonly effect: EffectPack | undefined;
  readonly oracle: OraclePack | undefined;
  readonly signals: RepoSignals;
};

const UI_FRAMEWORKS: ReadonlyArray<string> = [
  "react",
  "react-dom",
  "preact",
  "solid-js",
  "vue",
  "svelte",
  "next",
  "astro",
  "@tanstack/react-start",
  "react-router",
];

const DB_CLIENTS: ReadonlyArray<string> = [
  "drizzle-orm",
  "@effect/sql",
  "@effect/sql-pg",
  "@effect/sql-mysql2",
  "@effect/sql-sqlite-bun",
  "@effect/sql-sqlite-node",
  "@effect/sql-d1",
  "@effect/sql-drizzle",
  "postgres",
  "pg",
  "kysely",
  "@prisma/client",
  "mysql2",
  "better-sqlite3",
  "@libsql/client",
  "@neondatabase/serverless",
  "@planetscale/database",
];

const usesAny = (workspace: SignalWorkspace, names: ReadonlyArray<string>): boolean =>
  Array.some(workspace.dependencies, (name) => names.includes(name));

const encodeJsonString = Schema.encodeResult(Schema.fromJsonString(Schema.String));

export const jsonString = (value: string): string => Result.getOrThrow(encodeJsonString(value));

export const quoted = (names: ReadonlyArray<string>): string =>
  Array.join(Array.map(names, jsonString), ", ");

export const productKind = ({ kind }: SignalWorkspace): boolean =>
  kind !== undefined && kind !== "tooling";

export const isShell = ({ kind }: SignalWorkspace): boolean =>
  kind !== undefined && SHELL_KINDS.includes(kind);

export const isApp = ({ kind, library }: SignalWorkspace): boolean =>
  kind === "service" || (kind === "ui" && !library);

export const oracleOwners = ({ signals }: Facts): ReadonlyArray<SignalWorkspace> =>
  Array.filter(signals.workspaces, (workspace) => workspace.oracleFiles > 0 && !isShell(workspace));

export const uiWorkspaces = ({ signals }: Facts): ReadonlyArray<SignalWorkspace> =>
  Array.filter(
    signals.workspaces,
    (workspace) =>
      workspace.kind === "ui" &&
      workspace.serverPaths.length > 0 &&
      usesAny(workspace, UI_FRAMEWORKS),
  );

export const dbUsers = ({ signals }: Facts): ReadonlyArray<SignalWorkspace> =>
  Array.filter(signals.workspaces, (workspace) => usesAny(workspace, DB_CLIENTS));

export const usesEffect = ({ signals }: Facts): boolean =>
  Array.some(
    [
      signals.rootDependencies,
      ...Array.map(signals.workspaces, ({ dependencies }) => dependencies),
    ],
    (dependencies) => dependencies.includes("effect"),
  );

export const leaves = ({ signals }: Facts): ReadonlyArray<SignalWorkspace> =>
  Array.filter(
    signals.workspaces,
    ({ dependencies }) =>
      !Array.some(signals.workspaces, ({ name }) => dependencies.includes(name)),
  );

const dependents = (signals: RepoSignals, workspace: SignalWorkspace): number =>
  Array.filter(signals.workspaces, ({ dependencies }) => dependencies.includes(workspace.name))
    .length;

export const databaseSnippet = (facts: Facts): string =>
  Array.join(
    Array.map(
      Array.take(
        Array.sort(
          dbUsers(facts),
          Order.mapInput(Order.flip(Order.Number), (workspace: SignalWorkspace) =>
            dependents(facts.signals, workspace),
          ),
        ),
        1,
      ),
      ({ name }) => `Starship.database({ package: ${jsonString(name)} }),`,
    ),
    "",
  );

export const uiSnippet = (facts: Facts): string =>
  Array.join(
    Array.map(
      Array.filter(uiWorkspaces(facts), ({ ui }) => !ui),
      ({ name, serverPaths }) =>
        `${jsonString(name)}: { kind: "ui", ui: { serverPaths: [${quoted(serverPaths)}], allowServer: [] } },`,
    ),
    "\n",
  );
