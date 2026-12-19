export type CycleSearch = {
  readonly cycles: ReadonlyArray<ReadonlyArray<string>>;
  readonly truncated: boolean;
};

export const MAX_REPORTED_CYCLES = 100;

function successorsOf(
  graph: ReadonlyMap<string, ReadonlyArray<string>>,
  node: string,
): ReadonlyArray<string> {
  return [...new Set(graph.get(node) ?? [])].toSorted((a, b) => a.localeCompare(b));
}

function componentOf(
  graph: ReadonlyMap<string, ReadonlyArray<string>>,
  start: string,
  allowed: ReadonlySet<string>,
): ReadonlySet<string> {
  const walk = (next: (node: string) => ReadonlyArray<string>): ReadonlySet<string> => {
    const seen = new Set([start]);
    const queue = [start];
    for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
      for (const target of next(node)) {
        if (allowed.has(target) && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    return seen;
  };
  const forward = walk((node) => graph.get(node) ?? []);
  const reverse = new Map<string, Array<string>>();
  for (const [from, targets] of graph) {
    for (const to of targets) {
      reverse.set(to, [...(reverse.get(to) ?? []), from]);
    }
  }
  const backward = walk((node) => reverse.get(node) ?? []);
  return new Set([...forward].filter((node) => backward.has(node)));
}

export function findCycles(
  graph: ReadonlyMap<string, ReadonlyArray<string>>,
  limit: number = MAX_REPORTED_CYCLES,
): CycleSearch {
  const order = [...new Set([...graph.keys(), ...[...graph.values()].flat()])].toSorted((a, b) =>
    a.localeCompare(b),
  );
  const cycles: Array<ReadonlyArray<string>> = [];
  let truncated = false;
  for (const [index, start] of order.entries()) {
    if (truncated) {
      break;
    }
    const component = componentOf(graph, start, new Set(order.slice(index)));
    const successors = (node: string): ReadonlyArray<string> =>
      successorsOf(graph, node).filter((target) => component.has(target));
    if (component.size === 1 && !successors(start).includes(start)) {
      continue;
    }
    const blocked = new Set<string>();
    const blockedBy = new Map<string, Set<string>>();
    const path: Array<string> = [];
    const unblock = (node: string): void => {
      blocked.delete(node);
      const waiting = blockedBy.get(node);
      blockedBy.delete(node);
      for (const other of waiting ?? []) {
        if (blocked.has(other)) {
          unblock(other);
        }
      }
    };
    const circuit = (node: string): boolean => {
      let closed = false;
      path.push(node);
      blocked.add(node);
      for (const next of successors(node)) {
        if (cycles.length >= limit) {
          truncated = true;
          break;
        }
        if (next === start) {
          cycles.push([...path, start]);
          closed = true;
        } else if (!blocked.has(next) && circuit(next)) {
          closed = true;
        }
      }
      if (closed) {
        unblock(node);
      } else {
        for (const next of successors(node)) {
          const waiting = blockedBy.get(next) ?? new Set<string>();
          waiting.add(node);
          blockedBy.set(next, waiting);
        }
      }
      path.pop();
      return closed;
    };
    circuit(start);
  }
  return { cycles, truncated };
}
