import { readFileSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import type { SameFileGraph } from "./callee-graph.ts";
import { sameFileGraph } from "./callee-graph.ts";
import { isOracleFile } from "./files.ts";
import { lawOwnsInProgram, parseProgram } from "./law-calls.ts";
import { oracleMessage } from "./meta.ts";
import { discoverOracleFiles, nearestPackage } from "./package-files.ts";
import type { RuleDefinition } from "./rule.ts";

type OwnedLaw = {
  readonly id: string;
  readonly owns: ReadonlyArray<string>;
};

type CalleeCover = {
  readonly file: string;
  readonly callee: string;
  readonly law: string;
  readonly caller: string;
};

type GraphOf = (file: string) => SameFileGraph | undefined;

type OwnedFunction = {
  readonly file: string;
  readonly name: string;
};

const lawsCache = new Map<string, ReadonlyArray<OwnedLaw>>();

const graphCache = new Map<string, SameFileGraph | undefined>();

export function clearRedundantLawCaches(): void {
  lawsCache.clear();
  graphCache.clear();
}

function ownedFunction(entry: string): OwnedFunction | undefined {
  const at = entry.indexOf("#");
  const raw = at < 0 ? "" : entry.slice(0, at).replaceAll("\\", "/");
  const file = posix.normalize(raw);
  const name = at < 0 ? "" : entry.slice(at + 1);
  return raw.length === 0 || name.length === 0 || file.startsWith("../")
    ? undefined
    : { file, name };
}

function coverOf(
  law: OwnedLaw,
  callee: OwnedFunction,
  laws: ReadonlyArray<OwnedLaw>,
  graph: SameFileGraph,
): CalleeCover | undefined {
  let best: CalleeCover | undefined;
  let bestReach = 0;
  for (const other of laws) {
    if (other === law || other.id === law.id) {
      continue;
    }
    for (const caller of other.owns.flatMap((entry) => ownedFunction(entry) ?? [])) {
      const reach = caller.file === callee.file ? graph.reachOf(caller.name) : new Set<string>();
      if (
        caller.name !== callee.name &&
        reach.has(callee.name) &&
        !graph.reachOf(callee.name).has(caller.name) &&
        reach.size > bestReach
      ) {
        best = { file: callee.file, callee: callee.name, law: other.id, caller: caller.name };
        bestReach = reach.size;
      }
    }
  }
  return best;
}

function calleeCovers(
  law: OwnedLaw,
  laws: ReadonlyArray<OwnedLaw>,
  graphOf: GraphOf,
): ReadonlyArray<CalleeCover> | undefined {
  if (law.owns.length === 0) {
    return undefined;
  }
  const covers: Array<CalleeCover> = [];
  for (const entry of law.owns) {
    const callee = ownedFunction(entry);
    const graph = callee === undefined ? undefined : graphOf(callee.file);
    const cover =
      callee === undefined || graph === undefined || !graph.units.has(callee.name)
        ? undefined
        : coverOf(law, callee, laws, graph);
    if (cover === undefined) {
      return undefined;
    }
    covers.push(cover);
  }
  return covers;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function lawsOfFile(path: string): ReadonlyArray<OwnedLaw> {
  const cached = lawsCache.get(path);
  if (cached !== undefined) {
    return cached;
  }
  const text = readText(path);
  const program = text === undefined ? undefined : parseProgram(path, text);
  const laws =
    program === undefined ? [] : lawOwnsInProgram(program).map(({ id, owns }) => ({ id, owns }));
  lawsCache.set(path, laws);
  return laws;
}

function graphOfFile(path: string): SameFileGraph | undefined {
  if (graphCache.has(path)) {
    return graphCache.get(path);
  }
  const text = readText(path);
  const program = text === undefined ? undefined : parseProgram(path, text);
  const graph = program === undefined ? undefined : sameFileGraph(program);
  graphCache.set(path, graph);
  return graph;
}

function siblingLaws(packageDir: string, current: string): ReadonlyArray<OwnedLaw> {
  return discoverOracleFiles(packageDir)
    .map((file) => resolve(packageDir, file))
    .filter((path) => path !== current)
    .flatMap(lawsOfFile);
}

function describeCovers(covers: ReadonlyArray<CalleeCover>): string {
  return covers
    .map(
      (cover) =>
        `${cover.file}#${cover.callee} is in the call tree of ${cover.file}#${cover.caller}, which law "${cover.law}" owns`,
    )
    .join("; ");
}

function enclosingLaws(covers: ReadonlyArray<CalleeCover>): string {
  return [...new Set(covers.map((cover) => `"${cover.law}"`))].join(" and ");
}

export const noRedundantCalleeLaw: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Flag an oracleProperty whose owns entries are all functions that another law of the same package already reaches through a function it owns in the same source file; @tanstack/oracles mutates an owned function's whole static call tree, so the callee law repeats the caller law.",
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
        const local = lawOwnsInProgram(node);
        if (local.every((law) => law.owns.length === 0)) {
          return;
        }
        const laws: ReadonlyArray<OwnedLaw> = [...local, ...siblingLaws(owner.dir, filename)];
        const graphOf: GraphOf = (file) => graphOfFile(join(owner.dir, file));
        for (const law of local) {
          const covers = calleeCovers(law, laws, graphOf);
          if (covers !== undefined) {
            const enclosing = enclosingLaws(covers);
            context.report({
              node: law.node,
              message: oracleMessage(
                `Law "${law.id}" owns only functions another law already reaches in the same file: ${describeCovers(covers)}. @tanstack/oracles mutates every function in an owned function's static call tree, so ${enclosing} already judges these mutants, and the gap check reports any it does not kill. Fold "${law.id}" into ${enclosing}: move any promise its statement adds into the statement or model of ${enclosing}, then delete "${law.id}".`,
                "oracle/no-redundant-callee-law",
              ),
            });
          }
        }
      },
    };
  },
};
