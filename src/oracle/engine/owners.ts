import { compilerOptions } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import { ownership } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import typescript from "starship-engine:typescript";
import { stackOf } from "./error-text.ts";
import type { FoundOwners, OwnersReply, OwnersRequest, PackageOwners } from "./ownership.ts";

const isRefusal = (error: unknown): error is Error & { readonly fix: string } =>
  Error.isError(error) && "fix" in error && typeof error.fix === "string";

const programOf = (requests: ReadonlyArray<OwnersRequest>) => {
  const options = compilerOptions(typescript);
  const host = typescript.createCompilerHost(options);
  host.jsDocParsingMode = typescript.JSDocParsingMode.ParseForTypeInfo;
  const roots = [...new Set(requests.flatMap((request) => request.roots))];
  return typescript.createProgram(roots, options, host);
};

const answer = (
  program: ReturnType<typeof programOf>,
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
};

self.onmessage = ({ data }: MessageEvent<ReadonlyArray<PackageOwners>>) => {
  const program = programOf(data.map(({ request }) => request));
  for (const { package: owner, request } of data) {
    const found: FoundOwners = { package: owner, reply: answer(program, request) };
    postMessage(found);
  }
};
