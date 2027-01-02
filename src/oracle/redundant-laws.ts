import { Array, Option, String } from "effect";
import { basename, posix, resolve } from "node:path";
import type { OwnedCode, PackageGraph } from "./callee-graph.ts";
import { codeKey } from "./callee-graph.ts";
import { isOracleFile } from "./files.ts";
import { oracleMessage } from "./meta.ts";
import { nearestPackage } from "./package-files.ts";
import type { OwnedLaw } from "./package-laws.ts";
import { exportsOfPackage, graphOfPackage, lawsInProgram, siblingLaws } from "./package-laws.ts";
import type { RuleDefinition } from "./rule.ts";

type PackageLaws = {
  readonly laws: ReadonlyArray<OwnedLaw>;
  readonly graph: PackageGraph;
  readonly isExported: (file: string) => boolean;
};

type CalleeCover = {
  readonly callee: OwnedCode;
  readonly law: string;
  readonly place: string;
  readonly judged: boolean;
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

function ownedCodes(law: OwnedLaw): ReadonlyArray<OwnedCode> {
  return Array.flatMap(law.owns, (entry) => {
    const code = ownedCode(entry);
    return code === undefined ? [] : [code];
  });
}

function functionCover(
  law: OwnedLaw,
  callee: OwnedCode,
  { laws, graph }: PackageLaws,
): CalleeCover | undefined {
  let best: CalleeCover | undefined;
  let bestSize = 0;
  for (const other of laws) {
    if (other === law || other.id === law.id) {
      continue;
    }
    for (const caller of ownedCodes(other)) {
      const size = coverSize(callee, caller, graph);
      if (size > bestSize) {
        const wholeFile = caller.name === undefined && caller.file === callee.file;
        best = {
          callee,
          law: other.id,
          place: wholeFile
            ? `${codeKey(callee)} is in ${caller.file}, which law "${other.id}" owns whole`
            : `${codeKey(callee)} is in the call tree of ${codeKey(caller)}, which law "${other.id}" owns`,
          judged: caller.name !== undefined || wholeFile,
        };
        bestSize = size;
      }
    }
  }
  return best;
}

function wholeFileCover(
  law: OwnedLaw,
  callee: OwnedCode,
  { laws, graph, isExported }: PackageLaws,
): CalleeCover | undefined {
  const functions = Array.map(graph.functionsOf(callee.file) ?? [], codeKey);
  if (functions.length === 0 || isExported(callee.file)) {
    return undefined;
  }
  const reaches = (caller: OwnedCode, key: string): boolean => graph.reachOf(caller).has(key);
  const others: ReadonlyArray<OwnedLaw> = Array.filter(laws, (other) => other.id !== law.id);
  const callers = Array.flatMap(others, (other) =>
    Array.flatMap(ownedCodes(other), (code) =>
      code.file !== callee.file && Array.some(functions, (key) => reaches(code, key))
        ? [{ law: other, code }]
        : [],
    ),
  );
  const [first] = callers;
  const reachedFrom = (codes: ReadonlyArray<OwnedCode>): boolean =>
    Array.every(functions, (key) => Array.some(codes, (code) => reaches(code, key)));
  const codes = Array.map(callers, ({ code }) => code);
  if (
    first === undefined ||
    Array.some(callers, (caller) => caller.law.id !== first.law.id) ||
    Array.some(codes, (code) => callsBack(callee, code, graph)) ||
    !reachedFrom(codes)
  ) {
    return undefined;
  }
  return {
    callee,
    law: first.law.id,
    place: `every function of ${callee.file} is in the call tree of ${Array.join(Array.map(codes, codeKey), " and ")}, no law but "${first.law.id}" reaches it, and package.json exports no part of it`,
    judged:
      Array.some(ownedCodes(first.law), (code) => codeKey(code) === callee.file) ||
      reachedFrom(Array.filter(codes, (code) => code.name !== undefined)),
  };
}

function calleeCovers(law: OwnedLaw, known: PackageLaws): ReadonlyArray<CalleeCover> | undefined {
  if (law.owns.length === 0) {
    return undefined;
  }
  const covers: Array<CalleeCover> = [];
  for (const entry of law.owns) {
    const callee = ownedCode(entry);
    const cover = callee === undefined ? undefined : entryCover(law, callee, known);
    if (cover === undefined) {
      return undefined;
    }
    covers.push(cover);
  }
  return covers;
}

function entryCover(law: OwnedLaw, callee: OwnedCode, known: PackageLaws): CalleeCover | undefined {
  if (callee.name === undefined) {
    return wholeFileCover(law, callee, known);
  }
  return known.graph.isFunction(callee) ? functionCover(law, callee, known) : undefined;
}

function enclosingLaws(covers: ReadonlyArray<CalleeCover>): string {
  return Array.join([...new Set(Array.map(covers, (cover) => `"${cover.law}"`))], " and ");
}

function unjudgedCallees(covers: ReadonlyArray<CalleeCover>): ReadonlyArray<string> {
  return Array.flatMap(covers, ({ callee, judged }) => (judged ? [] : [codeKey(callee)]));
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
        "Flag an oracleProperty whose owns entries are all functions that another law of the same package already reaches through the code it owns, following calls across the package's relative imports; the callee law repeats the caller law. A whole-file entry counts when exactly one other law reaches every function of the file and package.json exports no part of it.",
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
        const exported = (file: string): boolean =>
          exportsOfPackage(owner.dir).has(resolve(owner.dir, file));
        const known = { laws, graph: graphOfPackage(owner.dir), isExported: exported };
        for (const law of local) {
          const covers = calleeCovers(law, known);
          if (covers !== undefined) {
            const enclosing = enclosingLaws(covers);
            context.report({
              node: law.node,
              message: oracleMessage(
                `Law "${law.id}" owns only functions another law of this package already reaches: ${Array.join(
                  Array.map(covers, ({ place }) => place),
                  "; ",
                )}. ${evidence(covers)} Fold "${law.id}" into ${enclosing}: move any promise its statement adds into the statement or model of ${enclosing}, then delete "${law.id}".`,
                "oracle/no-redundant-callee-law",
              ),
            });
          }
        }
      },
    };
  },
};
