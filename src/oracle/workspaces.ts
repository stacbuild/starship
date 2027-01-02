import { Function, Schema, String } from "effect";
import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { StarshipKind } from "../core/index.ts";

export const OracleWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: StarshipKind,
  db: Schema.optionalKey(Schema.String),
  uiServerPaths: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  domainReads: Schema.optionalKey(Schema.Boolean),
  sharedSchemas: Schema.optionalKey(Schema.Boolean),
  vendorParsers: Schema.optionalKey(Schema.Boolean),
  vendorDrivers: Schema.optionalKey(Schema.Boolean),
  featuresFrom: Schema.optionalKey(Schema.String),
});

export type OracleWorkspace = typeof OracleWorkspace.Type;

export const WORKSPACES_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      name: { type: "string" },
      dir: { type: "string" },
      kind: { type: "string" },
      db: { type: "string" },
      uiServerPaths: { type: "array", items: { type: "string" } },
      domainReads: { type: "boolean" },
      sharedSchemas: { type: "boolean" },
      vendorParsers: { type: "boolean" },
      vendorDrivers: { type: "boolean" },
      featuresFrom: { type: "string" },
    },
    required: ["name", "dir", "kind"],
  },
} as const;

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const absolute = resolve(path);
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(canonical(parent), basename(absolute));
  }
}

export const rootRelative: {
  (file: string): (root: string) => string;
  (root: string, file: string): string;
} = Function.dual(2, (root: string, file: string): string => {
  const absolute = join(canonical(dirname(resolve(file))), basename(file));
  return String.replace(
    /^\.\//,
    "",
  )(String.replaceAll("\\", "/")(relative(canonical(root), absolute)));
});

const depth = (dir: string): number => (dir === "." ? 0 : dir.length);

export const owningWorkspace: {
  (rel: string): (workspaces: ReadonlyArray<OracleWorkspace>) => OracleWorkspace | undefined;
  (workspaces: ReadonlyArray<OracleWorkspace>, rel: string): OracleWorkspace | undefined;
} = Function.dual(
  2,
  (workspaces: ReadonlyArray<OracleWorkspace>, rel: string): OracleWorkspace | undefined => {
    let best: OracleWorkspace | undefined;
    for (const workspace of workspaces) {
      const inside =
        workspace.dir === "." ||
        rel === workspace.dir ||
        String.startsWith(`${workspace.dir}/`)(rel);
      if (inside && (best === undefined || depth(workspace.dir) > depth(best.dir))) {
        best = workspace;
      }
    }
    return best;
  },
);

export const workspaceRelative: {
  (rel: string): (dir: string) => string;
  (dir: string, rel: string): string;
} = Function.dual(2, (dir: string, rel: string): string =>
  dir === "." ? rel : String.slice(dir.length + 1)(rel),
);
