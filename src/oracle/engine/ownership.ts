import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Declarations } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import { ownership, ownershipView, splitEntry } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { Ownership, OwnershipSnapshot } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { posix } from "@tanstack/oracles/oracle-gaps/paths.mjs";
import { sourceOwnersOf } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { SourceFile } from "@tanstack/oracles/oracle-gaps/typescript";
import { typescript } from "./syntax-nodes.ts";

export type OwnersRequest = {
  readonly pkg: string;
  readonly roots: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
  readonly declarations: Declarations;
};

export type OwnersReply =
  | { readonly kind: "found"; readonly snapshot: OwnershipSnapshot }
  | { readonly kind: "refused"; readonly cause: string; readonly fix: string }
  | { readonly kind: "failed"; readonly error: string };

export type Owners = Ownership & {
  readonly ofSources: (sources: ReadonlyArray<string>) => ReadonlySet<string>;
};

const entriesOf = (declarations: Declarations): ReadonlyArray<string> =>
  [...declarations.values()].flat();

export const namesFunctions = (declarations: Declarations): boolean =>
  entriesOf(declarations).some((entry) => entry.includes("#"));

const ownersFrom = (snapshot: OwnershipSnapshot): Owners => ({
  ...ownershipView(snapshot),
  ofSources: (sources) => sourceOwnersOf(snapshot, sources),
});

const ownersOfFiles = ({ pkg, sources, declarations }: OwnersRequest): Owners => {
  const parsed = new Map<string, SourceFile>();
  const getSourceFile = (name: string): SourceFile | undefined => {
    const known = parsed.get(name);
    if (known !== undefined || !existsSync(name)) {
      return known;
    }
    const { ScriptTarget, createSourceFile } = typescript;
    const file = createSourceFile(name, readFileSync(name, "utf8"), ScriptTarget.ESNext, true);
    parsed.set(name, file);
    return file;
  };
  const program = { getTypeChecker: () => undefined, getSourceFile };
  const found = ownership(typescript, program, pkg, declarations);
  return ownersFrom(found.snapshot(sources, [...declarations.keys()]));
};

const ownersOfFunctions = (request: OwnersRequest): Promise<Owners> => {
  const found = Promise.withResolvers<Owners>();
  const thread = new Worker(new URL("./owners.ts", import.meta.url).href);
  thread.onmessage = ({ data }: MessageEvent<OwnersReply>) => {
    void thread.terminate();
    switch (data.kind) {
      case "found":
        found.resolve(ownersFrom(data.snapshot));
        return;
      case "refused":
        found.reject(new Refusal(data.cause, data.fix));
        return;
      case "failed":
        found.reject(new Error(data.error));
    }
  };
  thread.onerror = ({ message }) => {
    found.reject(new Error(`the ownership thread failed: ${message}`));
  };
  thread.postMessage(request);
  return found.promise;
};

export const findOwners = (
  pkg: string,
  sources: ReadonlyArray<string>,
  authoredSources: ReadonlyArray<string>,
  declarations: Declarations,
): Promise<Owners> => {
  const entrySources = entriesOf(declarations).map((entry) => splitEntry(entry)[0]);
  const asked = [...new Set([...sources, ...authoredSources, ...entrySources])];
  const roots = [...new Set([...sources, ...entrySources])].map((source) =>
    posix(join(pkg, source)),
  );
  const request = { pkg, roots, sources: asked, declarations };
  return namesFunctions(declarations)
    ? ownersOfFunctions(request)
    : Promise.resolve(ownersOfFiles(request));
};
