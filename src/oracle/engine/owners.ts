import { Array } from "effect";
import typescript from "starship-engine:typescript";
import { findOwners, ownersProgram } from "./owners-program.ts";
import type { FoundOwners, PackageOwners } from "./owners-request.ts";

self.onmessage = ({ data }: MessageEvent<ReadonlyArray<PackageOwners>>) => {
  const program = ownersProgram(
    typescript,
    Array.map(data, ({ request }) => request),
  );
  for (const { package: owner, request } of data) {
    const found: FoundOwners = { package: owner, reply: findOwners(typescript, program, request) };
    postMessage(found);
  }
};
