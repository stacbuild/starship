import { Array, Function, String } from "effect";
import { join } from "node:path";
import type { Declarations } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import { splitEntry } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { OwnershipSnapshot } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { posix } from "@tanstack/oracles/oracle-gaps/paths.mjs";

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

const entriesOf = (declarations: Declarations): ReadonlyArray<string> =>
  [...declarations.values()].flat();

export const namesFunction = (entry: string): boolean => String.includes("#")(entry);

export const namesFunctions = (declarations: Declarations): boolean =>
  Array.some(entriesOf(declarations), namesFunction);

export const ownersRequest: {
  (
    sources: ReadonlyArray<string>,
    authoredSources: ReadonlyArray<string>,
    declarations: Declarations,
  ): (pkg: string) => OwnersRequest;
  (
    pkg: string,
    sources: ReadonlyArray<string>,
    authoredSources: ReadonlyArray<string>,
    declarations: Declarations,
  ): OwnersRequest;
} = Function.dual(
  4,
  (
    pkg: string,
    sources: ReadonlyArray<string>,
    authoredSources: ReadonlyArray<string>,
    declarations: Declarations,
  ): OwnersRequest => {
    const entrySources = Array.map(entriesOf(declarations), (entry) => splitEntry(entry)[0]);
    const roots = Array.map([...new Set([...sources, ...entrySources])], (source) =>
      posix(join(pkg, source)),
    );
    return {
      pkg,
      roots,
      sources: [...new Set([...sources, ...authoredSources, ...entrySources])],
      declarations,
    };
  },
);
