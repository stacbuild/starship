import { Array, Function } from "effect";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { applyAuthored } from "@tanstack/oracles/oracle-gaps/authored.mjs";
import type { AppliedMutant, AuthoredMutant } from "@tanstack/oracles/oracle-gaps/authored.mjs";
import { instrument } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { instrumentingCompiler } from "./compiler.ts";
import { callLocalSites } from "./sites.ts";

export type PatchedSource = {
  readonly mutant: AuthoredMutant;
  readonly path: string;
  readonly applied: AppliedMutant | undefined;
  readonly code: string;
};

export type InstrumentedPackage = {
  readonly code: ReadonlyMap<string, string>;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly patched: ReadonlyArray<PatchedSource>;
  readonly probes: ReadonlyArray<number>;
};

export const instrumentPackage: {
  (
    sources: ReadonlyArray<string>,
    authored: ReadonlyArray<AuthoredMutant>,
  ): (pkg: string) => InstrumentedPackage;
  (
    pkg: string,
    sources: ReadonlyArray<string>,
    authored: ReadonlyArray<AuthoredMutant>,
  ): InstrumentedPackage;
} = Function.dual(
  3,
  (
    pkg: string,
    sources: ReadonlyArray<string>,
    authored: ReadonlyArray<AuthoredMutant>,
  ): InstrumentedPackage => {
    const sites: Array<Mutant> = [];
    const code = new Map<string, string>();
    const addSites = (path: string, text: string, source: string): string => {
      const made = instrument(instrumentingCompiler, path, text, source, sites.length);
      sites.push(...made.mutants);
      return callLocalSites(made.code);
    };
    for (const source of sources) {
      const path = realpathSync(join(pkg, source));
      code.set(path, addSites(path, readFileSync(path, "utf8"), source));
    }
    const mutants = [...sites];
    const patched = Array.map(authored, (mutant): PatchedSource => {
      const path = realpathSync(join(pkg, mutant.source));
      const applied = applyAuthored(readFileSync(path, "utf8"), mutant);
      return {
        mutant,
        path,
        applied,
        code: applied === undefined ? "" : addSites(path, applied.text, mutant.source),
      };
    });
    const probes = Array.flatMap(sites, ({ number, probeGuard }) =>
      probeGuard === true ? [number] : [],
    );
    return { code, mutants, patched, probes };
  },
);
