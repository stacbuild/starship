import { Array, Function, Option, String } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue, unwrapTypeWrappers } from "./ast.ts";
import { childNodes, FUNCTION_TYPES, walkAst } from "./branches.ts";
import { inTypeContext, isBinding, isReference, scopeNames } from "./bindings.ts";

type LiveWait = {
  readonly node: AstNode;
  readonly name: string;
};

type Candidate = LiveWait & {
  readonly chain: ReadonlyArray<AstNode>;
};

type TestKind = "live" | "virtual" | "plain";

type Bindings = {
  readonly roots: ReadonlySet<string>;
  readonly effects: ReadonlySet<string>;
  readonly waits: ReadonlyMap<string, string>;
  readonly runners: ReadonlySet<string>;
  readonly clocks: ReadonlySet<string>;
  readonly tests: ReadonlySet<string>;
  readonly libraries: ReadonlySet<string>;
};

const EFFECT = "Effect";

const EFFECT_MODULE = "effect/Effect";

const EFFECT_SOURCE = /^(?:effect|@effect\/(?!vitest$)[^/]+)(?:\/|$)/;

const TEST_CLOCK_SOURCE = /^effect\/(?:testing\/)?Test(?:Clock|Context)$/;

const TEST_RUNNER_SOURCE =
  /^(?:bun:test|vitest|@jest\/globals|node:test|@effect\/vitest|@stacbuild\/starship\/testing)$/;

const WAITS: ReadonlySet<string> = new Set(["sleep", "delay"]);

const RUNNER = /^run(?:Promise|PromiseExit|Sync|SyncExit|Fork|Callback)(?:With)?$/;

const CLOCKS: ReadonlySet<string> = new Set(["TestClock", "TestContext"]);

const TEST_CALLS: ReadonlySet<string> = new Set([
  "test",
  "it",
  "beforeEach",
  "afterEach",
  "beforeAll",
  "afterAll",
]);

const VIRTUAL_CALLS: ReadonlySet<string> = new Set(["effect", "scoped"]);

function bindingsOf(program: AstNode): Bindings {
  const roots = new Set<string>();
  const effects = new Set([EFFECT]);
  const waits = new Map<string, string>();
  const runners = new Set<string>();
  const clocks = new Set(CLOCKS);
  const tests = new Set(TEST_CALLS);
  const libraries = new Set(["Layer"]);
  const bind = (source: string, imported: string | undefined, local: string): void => {
    if (EFFECT_SOURCE.test(source)) {
      libraries.add(local);
    } else if (local === EFFECT) {
      effects.delete(local);
    }
    if (
      TEST_CLOCK_SOURCE.test(source) ||
      (EFFECT_SOURCE.test(source) && CLOCKS.has(imported ?? ""))
    ) {
      clocks.add(local);
    } else if (source === "effect" && imported === undefined) {
      roots.add(local);
    } else if (source === "effect" && imported === EFFECT) {
      effects.add(local);
    } else if (source === EFFECT_MODULE && imported === undefined) {
      effects.add(local);
    } else if (source === EFFECT_MODULE && imported !== undefined) {
      if (WAITS.has(imported)) {
        waits.set(local, imported);
      } else if (RUNNER.test(imported)) {
        runners.add(local);
      }
    } else if (TEST_RUNNER_SOURCE.test(source) && TEST_CALLS.has(imported ?? "")) {
      tests.add(local);
    }
  };
  for (const statement of childNodes(program)) {
    const source =
      statement.type === "ImportDeclaration" ? stringLiteralValue(statement.source) : undefined;
    for (const specifier of source === undefined ? [] : (statement.specifiers ?? [])) {
      const local = specifier?.local?.name;
      if (source !== undefined && local !== undefined) {
        bind(source, propertyName(specifier?.imported), local);
      }
    }
  }
  return { roots, effects, waits, runners, clocks, tests, libraries };
}

function isEffectObject(node: AstNode | undefined, { roots, effects }: Bindings): boolean {
  if (node?.type === "MemberExpression") {
    const holder = unwrapTypeWrappers(node.object);
    return (
      memberName(node) === EFFECT && holder?.type === "Identifier" && roots.has(holder.name ?? "")
    );
  }
  return node?.type === "Identifier" && effects.has(node.name ?? "");
}

function waitName(
  node: AstNode,
  ancestors: ReadonlyArray<AstNode>,
  bindings: Bindings,
): string | undefined {
  if (node.type === "MemberExpression") {
    const name = memberName(node) ?? "";
    return WAITS.has(name) && isEffectObject(unwrapTypeWrappers(node.object), bindings)
      ? name
      : undefined;
  }
  return node.type === "Identifier" &&
    !isBinding(node, ancestors) &&
    isReference(node, ancestors) &&
    !inTypeContext(ancestors)
    ? bindings.waits.get(node.name ?? "")
    : undefined;
}

type Called = {
  readonly root: string | undefined;
  readonly members: ReadonlyArray<string>;
};

function calledPath(call: AstNode): Called {
  const members: Array<string> = [];
  let current = unwrapTypeWrappers(call.callee);
  while (current?.type === "MemberExpression" || current?.type === "CallExpression") {
    if (current.type === "MemberExpression") {
      members.push(memberName(current) ?? "");
      current = unwrapTypeWrappers(current.object);
    } else {
      current = unwrapTypeWrappers(current.callee);
    }
  }
  return { root: current?.type === "Identifier" ? current.name : undefined, members };
}

function isNamedTest({ root }: Called, call: AstNode, { libraries }: Bindings): boolean {
  const [title, ...rest] = call.arguments ?? [];
  return (
    !libraries.has(root ?? "") &&
    (title?.type === "TemplateLiteral" || stringLiteralValue(title) !== undefined) &&
    Array.some(rest, (argument) => FUNCTION_TYPES.has(argument?.type ?? ""))
  );
}

function testKind(node: AstNode, bindings: Bindings): TestKind | undefined {
  if (node.type !== "CallExpression") {
    return undefined;
  }
  const called = calledPath(node);
  const known = bindings.tests.has(called.root ?? "");
  if (!known && !isNamedTest(called, node, bindings)) {
    return undefined;
  }
  if (called.members.includes("live")) {
    return "live";
  }
  if (Array.some(called.members, (name) => VIRTUAL_CALLS.has(name))) {
    return "virtual";
  }
  return known ? "plain" : undefined;
}

const takesServices = (node: AstNode | undefined): boolean => {
  const name = node?.type === "MemberExpression" ? memberName(node) : node?.name;
  return name !== undefined && String.endsWith("With")(name);
};

function isRunner(operand: AstNode | null | undefined, runners: ReadonlySet<string>): boolean {
  const node = unwrapTypeWrappers(operand);
  switch (node?.type) {
    case "MemberExpression":
      return RUNNER.test(memberName(node) ?? "");
    case "Identifier":
      return runners.has(node.name ?? "");
    default:
      return false;
  }
}

function isRunCall(node: AstNode, { runners }: Bindings): boolean {
  return (
    node.type === "CallExpression" &&
    Array.some([node.callee, ...(node.arguments ?? [])], (operand) => {
      const outer = unwrapTypeWrappers(operand);
      const callee =
        outer?.type === "CallExpression" ? unwrapTypeWrappers(outer.callee) : undefined;
      return isRunner(outer, runners) || (takesServices(callee) && isRunner(callee, runners));
    })
  );
}

function referencesClock(scope: AstNode, { clocks }: Bindings): boolean {
  let found = false;
  walkAst(scope, (node, ancestors) => {
    found ||=
      (node.type === "MemberExpression" && CLOCKS.has(memberName(node) ?? "")) ||
      (node.type === "Identifier" &&
        clocks.has(node.name ?? "") &&
        !isBinding(node, ancestors) &&
        isReference(node, ancestors) &&
        !inTypeContext(ancestors));
  });
  return found;
}

function hasVirtualTest(program: AstNode, bindings: Bindings): boolean {
  let found = false;
  walkAst(program, (node) => {
    found ||= testKind(node, bindings) === "virtual";
  });
  return found;
}

function waitsLive(
  chain: ReadonlyArray<AstNode>,
  bindings: Bindings,
  allowsLooseWaits: () => boolean,
): boolean {
  const testAt = Option.getOrElse(
    Array.findLastIndex(chain, (node) => testKind(node, bindings) !== undefined),
    () => -1,
  );
  const testCall = chain[testAt];
  const kind = testCall === undefined ? undefined : testKind(testCall, bindings);
  if (kind === "live") {
    return true;
  }
  if (kind === "plain" && testCall !== undefined) {
    return !referencesClock(testCall, bindings);
  }
  const runAt = Option.getOrElse(
    Array.findLastIndex(chain, (node) => isRunCall(node, bindings)),
    () => -1,
  );
  const runCall = chain[runAt];
  if (runCall !== undefined && runAt > testAt) {
    const owner = Option.getOrUndefined(
      Array.findLast(chain.slice(testAt + 1, runAt), ({ type }) => FUNCTION_TYPES.has(type)),
    );
    return !referencesClock(owner ?? runCall, bindings);
  }
  return kind === undefined && !allowsLooseWaits();
}

export const liveClockWaits: {
  (allowLoose: boolean): (program: AstNode) => ReadonlyArray<LiveWait>;
  (program: AstNode, allowLoose: boolean): ReadonlyArray<LiveWait>;
} = Function.dual(2, (program: AstNode, allowLoose: boolean): ReadonlyArray<LiveWait> => {
  const bindings = bindingsOf(program);
  const names = scopeNames();
  const candidates: Array<Candidate> = [];
  walkAst(program, (node, ancestors) => {
    names.declare(node, ancestors);
    const name = waitName(node, ancestors, bindings);
    if (name !== undefined) {
      candidates.push({ node, name: `${EFFECT}.${name}`, chain: [...ancestors] });
    }
  });
  let loose: boolean | undefined;
  const allowsLooseWaits = (): boolean => {
    loose ??= allowLoose || referencesClock(program, bindings) || hasVirtualTest(program, bindings);
    return loose;
  };
  return Array.flatMap(candidates, ({ node, name, chain }) => {
    const shadowed = node.type === "Identifier" && names.shadows(node.name ?? "", chain.slice(1));
    return !shadowed && waitsLive(chain, bindings, allowsLooseWaits) ? [{ node, name }] : [];
  });
});
