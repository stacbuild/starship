import { Array, Option, String } from "effect";
import { basename, posix, resolve } from "node:path";
import type { OwnedCode, PackageGraph } from "./callee-graph.ts";
import { codeKey } from "./callee-graph.ts";
import { isOracleFile } from "./files.ts";
import { oracleMessage } from "./meta.ts";
import { nearestPackage } from "./package-files.ts";
import type { OwnedLaw } from "./package-laws.ts";
import { graphOfPackage, lawsInProgram, siblingLaws } from "./package-laws.ts";
import type { RuleDefinition } from "./rule.ts";

type CalleeCover = {
  readonly callee: OwnedCode;
  readonly law: string;
  readonly caller: OwnedCode;
};

export function ownedCode(entry: string): OwnedCode | undefined {
  const at = Option.getOrElse(String.indexOf("#")(entry), () => -1);
  const raw = String.replaceAll("\\", "/")(at < 0 ? entry : String.slice(0, at)(entry));
  const file = posix.normalize(raw);
  const name = at < 0 ? undefined : String.slice(at + 1)(entry);
  return raw.length === 0 || name === "" || String.startsWith("../")(file)
    ? undefined
    : { file, name };
}

function callsBack(callee: OwnedCode, caller: OwnedCode, graph: PackageGraph): boolean {
  const back = graph.reachOf(callee);
  return caller.name === undefined
    ? Array.some([...back], (key) => String.startsWith(`${caller.file}#`)(key))
    : back.has(codeKey(caller));
}

function coverSize(callee: OwnedCode, caller: OwnedCode, graph: PackageGraph): number {
  if (caller.name === undefined && caller.file === callee.file) {
    return Number.POSITIVE_INFINITY;
  }
  const reach = graph.reachOf(caller);
  return codeKey(caller) !== codeKey(callee) &&
    reach.has(codeKey(callee)) &&
    !callsBack(callee, caller, graph)
    ? reach.size
    : 0;
}

function coverOf(
  law: OwnedLaw,
  callee: OwnedCode,
  laws: ReadonlyArray<OwnedLaw>,
  graph: PackageGraph,
): CalleeCover | undefined {
  let best: CalleeCover | undefined;
  let bestSize = 0;
  for (const other of laws) {
    if (other === law || other.id === law.id) {
      continue;
    }
    for (const caller of Array.flatMap(other.owns, (entry) => {
      const code = ownedCode(entry);
      return code === undefined ? [] : [code];
    })) {
      const size = coverSize(callee, caller, graph);
      if (size > bestSize) {
        best = { callee, law: other.id, caller };
        bestSize = size;
      }
    }
  }
  return best;
}

function calleeCovers(
  law: OwnedLaw,
  laws: ReadonlyArray<OwnedLaw>,
  graph: PackageGraph,
): ReadonlyArray<CalleeCover> | undefined {
  if (law.owns.length === 0) {
    return undefined;
  }
  const covers: Array<CalleeCover> = [];
  for (const entry of law.owns) {
    const callee = ownedCode(entry);
    const cover =
      callee?.name === undefined || !graph.isFunction(callee)
        ? undefined
        : coverOf(law, callee, laws, graph);
    if (cover === undefined) {
      return undefined;
    }
    covers.push(cover);
  }
  return covers;
}

function describeCover({ callee, caller, law }: CalleeCover): string {
  return caller.name === undefined && caller.file === callee.file
    ? `${codeKey(callee)} is in ${caller.file}, which law "${law}" owns whole`
    : `${codeKey(callee)} is in the call tree of ${codeKey(caller)}, which law "${law}" owns`;
}

function enclosingLaws(covers: ReadonlyArray<CalleeCover>): string {
  return Array.join([...new Set(Array.map(covers, (cover) => `"${cover.law}"`))], " and ");
}

function unjudgedCallees(covers: ReadonlyArray<CalleeCover>): ReadonlyArray<string> {
  return Array.flatMap(covers, ({ callee, caller }) =>
    caller.name === undefined && caller.file !== callee.file ? [codeKey(callee)] : [],
  );
}

function evidence(covers: ReadonlyArray<CalleeCover>): string {
  const enclosing = enclosingLaws(covers);
  const unjudged = unjudgedCallees(covers);
  return unjudged.length === 0
    ? `@tanstack/oracles mutates every function in an owned function's static call tree, so ${enclosing} already judges these mutants, and the gap check reports any it does not kill.`
    : `A whole-file owns entry covers only that file's own functions, so add ${Array.join(unjudged, ", ")} to the owns list of ${enclosing}, and the gap check reports any mutant it does not kill.`;
}

export const noRedundantCalleeLaw: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag an oracleProperty whose owns entries are all functions that another law of the same package already reaches through the code it owns, following calls across the package's relative imports; the callee law repeats the caller law.",
    },
    schema: [],
  },
  create(context) {
    const filename = resolve(context.filename);
    const owner = isOracleFile(basename(filename)) ? nearestPackage(filename) : undefined;
    if (owner === undefined) {
      return {};
    }
    return {
      Program(node) {
        const local = lawsInProgram(filename, node);
        if (Array.every(local, (law) => law.owns.length === 0)) {
          return;
        }
        const laws: ReadonlyArray<OwnedLaw> = [...local, ...siblingLaws(owner.dir, filename)];
        const graph = graphOfPackage(owner.dir);
        for (const law of local) {
          const covers = calleeCovers(law, laws, graph);
          if (covers !== undefined) {
            const enclosing = enclosingLaws(covers);
            context.report({
              node: law.node,
              message: oracleMessage(
                `Law "${law.id}" owns only functions another law of this package already reaches: ${Array.join(Array.map(covers, describeCover), "; ")}. ${evidence(covers)} Fold "${law.id}" into ${enclosing}: move any promise its statement adds into the statement or model of ${enclosing}, then delete "${law.id}".`,
                "oracle/no-redundant-callee-law",
              ),
            });
          }
        }
      },
    };
  },
};
