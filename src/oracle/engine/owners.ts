import { compilerOptions } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import { ownership } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import typescript from "starship-engine:typescript";
import { stackOf } from "./error-text.ts";
import type { OwnersReply, OwnersRequest } from "./ownership.ts";

const isRefusal = (error: unknown): error is Error & { readonly fix: string } =>
  Error.isError(error) && "fix" in error && typeof error.fix === "string";

const answer = ({ pkg, roots, sources, declarations }: OwnersRequest): OwnersReply => {
  const options = compilerOptions(typescript);
  const host = typescript.createCompilerHost(options);
  host.jsDocParsingMode = typescript.JSDocParsingMode.ParseForTypeInfo;
  const program = typescript.createProgram(roots, options, host);
  const { snapshot } = ownership(typescript, program, pkg, declarations);
  return { kind: "found", snapshot: snapshot(sources, [...declarations.keys()]) };
};

self.onmessage = ({ data }: MessageEvent<OwnersRequest>) => {
  try {
    postMessage(answer(data));
  } catch (error) {
    const reply: OwnersReply = isRefusal(error)
      ? { kind: "refused", cause: error.message, fix: error.fix }
      : { kind: "failed", error: stackOf(error) };
    postMessage(reply);
  }
};
