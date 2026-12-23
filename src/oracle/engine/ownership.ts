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

export type PackageOwners = { readonly package: number; readonly request: OwnersRequest };

export type FoundOwners = { readonly package: number; readonly reply: OwnersReply };

export type Owners = Ownership & {
  readonly ofSources: (sources: ReadonlyArray<string>) => ReadonlySet<string>;
};

const entriesOf = (declarations: Declarations): ReadonlyArray<string> =>
  [...declarations.values()].flat();

const namesFunction = (entry: string): boolean => entry.includes("#");

export const namesFunctions = (declarations: Declarations): boolean =>
  entriesOf(declarations).some(namesFunction);

const ownersFrom = (snapshot: OwnershipSnapshot): Owners => ({
  ...ownershipView(snapshot),
  ofSources: (sources) => sourceOwnersOf(snapshot, sources),
});

export const ownersOfFiles = ({ pkg, sources, declarations }: OwnersRequest): Owners => {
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

export const ownersIn = (reply: OwnersReply): Owners => {
  switch (reply.kind) {
    case "found":
      return ownersFrom(reply.snapshot);
    case "refused":
      throw new Refusal(reply.cause, reply.fix);
    case "failed":
      throw new Error(reply.error);
  }
};

export const wholeFileOwners = (request: OwnersRequest): Owners => {
  const entries = [...request.declarations].map(
    ([file, owned]) => [file, owned.filter((entry) => !namesFunction(entry))] as const,
  );
  return ownersOfFiles({ ...request, declarations: new Map(entries) });
};

export const ownersRequest = (
  pkg: string,
  sources: ReadonlyArray<string>,
  authoredSources: ReadonlyArray<string>,
  declarations: Declarations,
): OwnersRequest => {
  const entrySources = entriesOf(declarations).map((entry) => splitEntry(entry)[0]);
  const roots = [...new Set([...sources, ...entrySources])].map((source) =>
    posix(join(pkg, source)),
  );
  return {
    pkg,
    roots,
    sources: [...new Set([...sources, ...authoredSources, ...entrySources])],
    declarations,
  };
};
