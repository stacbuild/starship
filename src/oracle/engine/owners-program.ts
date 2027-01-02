import { Array, Function } from "effect";
import { compilerOptions } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import { ownership } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { Program } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { FullCompiler } from "@tanstack/oracles/oracle-gaps/typescript";
import { stackOf } from "./error-text.ts";
import type { OwnersReply, OwnersRequest } from "./owners-request.ts";
import { isRefusal } from "./refusals.ts";

export const ownersProgram: {
  (requests: ReadonlyArray<OwnersRequest>): (typescript: FullCompiler) => Program;
  (typescript: FullCompiler, requests: ReadonlyArray<OwnersRequest>): Program;
} = Function.dual(
  2,
  (typescript: FullCompiler, requests: ReadonlyArray<OwnersRequest>): Program => {
    const options = compilerOptions(typescript);
    const host = typescript.createCompilerHost(options);
    host.jsDocParsingMode = typescript.JSDocParsingMode.ParseForTypeInfo;
    const roots = [...new Set(Array.flatMap(requests, (request) => request.roots))];
    return typescript.createProgram(roots, options, host);
  },
);

export const findOwners: {
  (program: Program, arg2: OwnersRequest): (typescript: FullCompiler) => OwnersReply;
  (typescript: FullCompiler, program: Program, arg2: OwnersRequest): OwnersReply;
} = Function.dual(
  3,
  (
    typescript: FullCompiler,
    program: Program,
    { pkg, sources, declarations }: OwnersRequest,
  ): OwnersReply => {
    try {
      const { snapshot } = ownership(typescript, program, pkg, declarations);
      return { kind: "found", snapshot: snapshot(sources, [...declarations.keys()]) };
    } catch (error) {
      return isRefusal(error)
        ? { kind: "refused", cause: error.message, fix: error.fix }
        : { kind: "failed", error: stackOf(error) };
    }
  },
);
