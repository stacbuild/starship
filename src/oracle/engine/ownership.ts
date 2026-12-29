import { Array } from "effect";
import { existsSync, readFileSync } from "node:fs";
import { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import { ownership, ownershipView } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { Ownership, OwnershipSnapshot } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { sourceOwnersOf } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { SourceFile } from "@tanstack/oracles/oracle-gaps/typescript";
import type { OwnersReply, OwnersRequest } from "./owners-request.ts";
import { namesFunction } from "./owners-request.ts";
import { typescript } from "./syntax-nodes.ts";

export type Owners = Ownership & {
  readonly ofSources: (sources: ReadonlyArray<string>) => ReadonlySet<string>;
};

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
  const entries = Array.map(
    [...request.declarations],
    ([file, owned]) => [file, Array.filter(owned, (entry) => !namesFunction(entry))] as const,
  );
  return ownersOfFiles({ ...request, declarations: new Map(entries) });
};
