import { Array, Option } from "effect";
import {
  COLLECTIONS,
  ELEMENT_METHODS,
  ELEMENT_READS,
  ERROR_HANDLERS,
  CAUSE_BRANCHES,
  FAILURE_BRANCHES,
  FAILURE_OPTIONS,
  GUARDS,
  LIST_METHODS,
  OPTIONAL_ELEMENTS,
  REIFIED_CALLS,
  REIFIED_HANDLERS,
  REIFIED_TRANSFORMS,
  TRANSPARENT,
  VALUE_BRANCHES,
  WRITE_METHODS,
} from "./error-operations.ts";
import { elementSlots, functionOf, handlersIn, isDeferred, memberName } from "./error-syntax.ts";
import type { ErrorTypes } from "./error-types.ts";
import type { Shape } from "./error-shape.ts";
import {
  anyMember,
  CAUSE,
  CLEAN,
  effectOf,
  EXIT,
  failureOf,
  joinAll,
  joinShapes,
  listOf,
  recordOf,
  RESULT,
} from "./error-shape.ts";
import type { Binding, ModuleScope, Resolve, Sited } from "./module-scope.ts";
import { lookup, namePath, nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode } from "./rule.ts";
import { propertyName } from "./rule.ts";
import { unwrapExpression } from "./scope.ts";

type FlowProgram = {
  readonly resolve: Resolve;
  readonly types: ErrorTypes;
  readonly facts: ReadonlyArray<Sited>;
  readonly returns: ReadonlyMap<AstNode, ReadonlyArray<Sited>>;
  readonly functionScopes: ReadonlyMap<AstNode, ModuleScope>;
};

export type ErrorFlow = {
  readonly shapeOf: (expression: Sited) => Shape;
  readonly calledEffect: (call: Sited) => string | undefined;
  readonly effectNameOf: (expression: Sited) => string | undefined;
};

type Operation = {
  readonly name: string;
  readonly self: Shape;
  readonly args: ReadonlyArray<Sited>;
};

const MAX_PASSES = 8;

const at = (node: AstNode | null | undefined, { scope }: Sited): Sited | undefined =>
  node === undefined || node === null ? undefined : { node, scope };

const argumentsOf = (call: Sited): ReadonlyArray<Sited> =>
  Array.map(nodesAt(call.node, "arguments"), (node) => ({ node, scope: call.scope }));

function memberShape(shape: Shape, name: string | undefined, label: string): Shape {
  if (name === undefined) {
    return anyMember(shape);
  }
  const reified =
    (name === "failure" && shape.result === true) || (name === "cause" && shape.exit === true)
      ? failureOf(label)
      : CLEAN;
  return joinShapes(shape.fields?.get(name) ?? CLEAN, reified);
}

function slotShape(shape: Shape, index: number): Shape {
  return joinShapes(shape.fields?.get(`${index}`) ?? CLEAN, shape.element ?? CLEAN);
}

function withField(name: string | undefined, shape: Shape): Shape {
  return name === undefined ? listOf(shape) : recordOf([[name, shape]]);
}

const allOf = (self: Shape, options: Sited | undefined): Shape => {
  const mode = Array.findFirst(
    nodesAt(options?.node, "properties"),
    (property) => memberName(property) === "mode",
  );
  const settled = Option.isSome(mode) && propertyName(nodeAt(mode.value, "value")) === "result";
  const succeeded = (shape: Shape): Shape => (settled ? RESULT : (shape.effect ?? CLEAN));
  const fields = Array.map(
    [...(self.fields ?? [])],
    ([name, shape]) => [name, succeeded(shape)] as const,
  );
  return effectOf(joinShapes(recordOf(fields), listOf(succeeded(self.element ?? CLEAN))));
};

export function errorFlow({
  resolve,
  types,
  facts,
  returns,
  functionScopes,
}: FlowProgram): ErrorFlow {
  const shapes = new Map<Binding, Shape>();
  const active = new Set<AstNode>();
  let changed = false;

  const effectNameOf = ({ node, scope }: Sited): string | undefined => {
    const path = namePath(node);
    const resolved = path === undefined ? undefined : resolve({ path, scope, meaning: "values" });
    return resolved?.kind === "effect" ? resolved.name : undefined;
  };

  const calledEffect = (call: Sited): string | undefined => {
    const callee = at(call.node.callee, call);
    return callee === undefined ? undefined : effectNameOf(callee);
  };

  const read = (node: AstNode | null | undefined, site: Sited): Shape => {
    const expression = at(unwrapExpression(node), site);
    return expression === undefined ? CLEAN : shapeOf(expression);
  };

  const bind = (pattern: AstNode | undefined, scope: ModuleScope, shape: Shape): void => {
    if (pattern === undefined || shape === CLEAN) {
      return;
    }
    switch (pattern.type) {
      case "Identifier":
        write({ node: pattern, scope }, shape);
        return;
      case "AssignmentPattern":
        bind(nodeAt(pattern, "left"), scope, shape);
        return;
      case "RestElement":
        bind(nodeAt(pattern, "argument"), scope, shape);
        return;
      case "ArrayPattern":
        for (const [index, element] of elementSlots(pattern).entries()) {
          bind(element, scope, element?.type === "RestElement" ? shape : slotShape(shape, index));
        }
        return;
      case "ObjectPattern":
        for (const property of nodesAt(pattern, "properties")) {
          const name = memberName(property);
          bind(
            property.type === "RestElement" ? property : nodeAt(property, "value"),
            scope,
            property.type === "RestElement"
              ? shape
              : memberShape(shape, name, `the destructured \`${name}\``),
          );
        }
        return;
      default:
        return;
    }
  };

  const write = (target: Sited, shape: Shape): void => {
    const node = unwrapExpression(target.node);
    if (node === undefined || shape === CLEAN) {
      return;
    }
    if (node.type === "ObjectPattern" || node.type === "ArrayPattern") {
      bind(node, target.scope, shape);
      return;
    }
    if (node.type === "MemberExpression") {
      const object = at(node.object, target);
      if (object !== undefined) {
        write(object, withField(memberName(node), shape));
      }
      return;
    }
    const path = namePath(node);
    const binding =
      path === undefined ? undefined : lookup({ path, scope: target.scope, meaning: "values" });
    if (binding !== undefined) {
      const before = shapes.get(binding) ?? CLEAN;
      const after = joinShapes(before, shape);
      changed ||= after !== before;
      shapes.set(binding, after);
    }
  };

  const returned = (fn: AstNode | undefined): Shape => {
    const scope = fn === undefined ? undefined : functionScopes.get(fn);
    if (fn === undefined || scope === undefined || active.has(fn) || isDeferred(fn)) {
      return CLEAN;
    }
    active.add(fn);
    const body = nodeAt(fn, "body");
    const shape =
      body?.type === "BlockStatement"
        ? joinAll(Array.map(returns.get(fn) ?? [], shapeOf))
        : read(body, { node: fn, scope });
    active.delete(fn);
    return shape;
  };

  const callWith = (callback: Sited | undefined, argument: Shape): Shape => {
    const fn = functionOf(callback);
    const scope = fn === undefined ? undefined : functionScopes.get(fn);
    if (fn !== undefined && scope !== undefined) {
      bind(nodesAt(fn, "params")[0], scope, argument);
    }
    return returned(fn);
  };

  const failWith = (callback: Sited, source: string): Shape => {
    const [parameter] = nodesAt(functionOf(callback), "params");
    const name = parameter?.type === "Identifier" ? parameter.name : undefined;
    return callWith(
      callback,
      failureOf(
        name === undefined
          ? `the error from \`${source}\``
          : `\`${name}\`, the error from \`${source}\``,
      ),
    );
  };

  const matched = ({ name, args }: Operation): Shape => {
    const outcomes = joinAll(
      Array.map(Array.flatMap(args, handlersIn), ([branch, handler]) =>
        branch !== "onFailure"
          ? callWith(handler, CLEAN)
          : CAUSE_BRANCHES.has(name)
            ? callWith(handler, CAUSE)
            : failWith(handler, name),
      ),
    );
    return VALUE_BRANCHES.has(name) ? effectOf(outcomes) : outcomes;
  };

  const operate = (operation: Operation): Shape => {
    const { name, self, args } = operation;
    const [first] = args;
    if (ERROR_HANDLERS.has(name)) {
      for (const [, handler] of Array.flatMap(args, handlersIn)) {
        failWith(handler, name);
      }
      return name === "Effect.tapError" || name === "Effect.tapErrorTag" ? self : CLEAN;
    }
    const received = REIFIED_HANDLERS.get(name);
    if (received !== undefined) {
      callWith(first, received);
      return name === "Effect.catchCause" ? CLEAN : self;
    }
    const reified = REIFIED_CALLS.get(name) ?? REIFIED_TRANSFORMS.get(name);
    if (reified !== undefined) {
      return reified;
    }
    if (FAILURE_BRANCHES.has(name)) {
      return matched(operation);
    }
    if (TRANSPARENT.has(name)) {
      return joinShapes(self, name === "Array.filter" ? listOf(guardShape(first)) : CLEAN);
    }
    if (ELEMENT_READS.has(name)) {
      return self.element ?? CLEAN;
    }
    if (OPTIONAL_ELEMENTS.has(name)) {
      return listOf(anyMember(self));
    }
    if (FAILURE_OPTIONS.has(name)) {
      return listOf(failureOf(`the error from \`${name}\``));
    }
    switch (name) {
      case "Effect.result":
        return effectOf(RESULT);
      case "Effect.exit":
        return effectOf(EXIT);
      case "Effect.all":
        return allOf(self, first);
      case "Effect.map":
        return effectOf(callWith(first, self.effect ?? CLEAN));
      case "Effect.flatMap":
      case "Effect.andThen":
        return callWith(first, self.effect ?? CLEAN);
      case "Effect.forEach":
        return effectOf(listOf(callWith(first, anyMember(self)).effect ?? CLEAN));
      case "Array.map":
      case "Option.map":
        return listOf(callWith(first, anyMember(self)));
      case "Array.append":
      case "Array.prepend":
        return joinShapes(self, listOf(first === undefined ? CLEAN : shapeOf(first)));
      case "Array.getFailures":
      case "Cause.prettyErrors":
        return listOf(failureOf(`the errors from \`${name}\``));
      case "Exit.getCause":
        return listOf(CAUSE);
      case "Cause.squash":
        return failureOf("the error from `Cause.squash`");
      case "Array.make":
        return listOf(joinAll([self, ...Array.map(args, shapeOf)]));
      case "Array.of":
      case "Option.some":
      case "Option.fromNullishOr":
        return listOf(self);
      default:
        return CLEAN;
    }
  };

  const guardShape = (guard: Sited | undefined): Shape =>
    GUARDS.get((guard === undefined ? undefined : effectNameOf(guard)) ?? "") ?? CLEAN;

  const piped = (self: Shape, stages: ReadonlyArray<Sited>): Shape =>
    Array.reduce(stages, self, (shape, stage) => {
      const node = unwrapExpression(stage.node);
      const call = at(node, stage);
      if (node?.type === "CallExpression" && call !== undefined) {
        const name = calledEffect(call);
        return name === undefined ? CLEAN : operate({ name, self: shape, args: argumentsOf(call) });
      }
      const name = effectNameOf(stage);
      return name === undefined ? callWith(stage, shape) : operate({ name, self: shape, args: [] });
    });

  const effectCall = (name: string, args: ReadonlyArray<Sited>): Shape => {
    const [self, ...rest] = args;
    const guard = GUARDS.get(name);
    if (self === undefined || guard !== undefined) {
      if (self !== undefined && guard !== undefined) {
        write(self, guard);
      }
      return CLEAN;
    }
    if (REIFIED_TRANSFORMS.has(name) && rest.length === 0) {
      return CLEAN;
    }
    if (name === "pipe" || name === "Function.pipe") {
      return piped(shapeOf(self), rest);
    }
    const dataLast =
      ERROR_HANDLERS.has(name) ||
      (rest.length === 0 && (FAILURE_BRANCHES.has(name) || REIFIED_HANDLERS.has(name)));
    return operate({ name, self: shapeOf(self), args: dataLast ? args : rest });
  };

  const methodCall = (call: Sited, callee: AstNode): Shape => {
    const args = argumentsOf(call);
    const method = memberName(callee) ?? "";
    const receiver = at(callee.object, call);
    if (receiver === undefined) {
      return CLEAN;
    }
    if (method === "make") {
      const error = types.errorClass(receiver);
      return error === undefined
        ? joinAll(Array.map(args, shapeOf))
        : failureOf(`\`${error}.make\``);
    }
    if (WRITE_METHODS.has(method)) {
      write(
        receiver,
        listOf(method === "set" ? tupleShape(args) : joinAll(Array.map(args, elementShape))),
      );
    }
    const self = shapeOf(receiver);
    if (method === "pipe") {
      return piped(self, args);
    }
    const element = anyMember(self);
    const [first] = args;
    const outcome = element === CLEAN ? CLEAN : callWith(first, element);
    if (method === "map" || method === "flatMap") {
      return listOf(joinShapes(outcome, method === "flatMap" ? anyMember(outcome) : CLEAN));
    }
    if (LIST_METHODS.has(method)) {
      const added = method === "concat" ? joinAll(Array.map(args, shapeOf)) : CLEAN;
      return joinAll([self, added, method === "filter" ? listOf(guardShape(first)) : CLEAN]);
    }
    if (method === "get" || method === "values") {
      const held = memberShape(element, "1", "");
      return method === "get" ? held : listOf(held === CLEAN ? element : held);
    }
    return ELEMENT_METHODS.has(method) ? joinShapes(element, guardShape(first)) : CLEAN;
  };

  const tupleShape = (items: ReadonlyArray<Sited>): Shape =>
    recordOf(Array.map(items, (item, index) => [`${index}`, shapeOf(item)] as const));

  const elementShape = (item: Sited): Shape =>
    item.node.type === "SpreadElement"
      ? anyMember(read(nodeAt(item.node, "argument"), item))
      : shapeOf(item);

  const constructed = (expression: Sited): Shape => {
    const callee = at(unwrapExpression(expression.node.callee), expression);
    if (callee === undefined) {
      return CLEAN;
    }
    const error = types.errorClass(callee);
    if (error !== undefined) {
      return failureOf(`\`new ${error}\``);
    }
    const name = propertyName(callee.node) ?? "";
    const collection =
      COLLECTIONS.has(name) &&
      lookup({ path: [name], scope: callee.scope, meaning: "values" }) === undefined;
    const held = collection ? joinAll(Array.map(argumentsOf(expression), shapeOf)) : CLEAN;
    return name === "Array" ? listOf(held) : held;
  };

  const objectShape = (expression: Sited): Shape =>
    joinAll(
      Array.map(nodesAt(expression.node, "properties"), (property) =>
        property.type === "SpreadElement"
          ? read(nodeAt(property, "argument"), expression)
          : withField(memberName(property), read(nodeAt(property, "value"), expression)),
      ),
    );

  const callShape = (call: Sited): Shape => {
    const callee = unwrapExpression(call.node.callee);
    const name = calledEffect(call);
    if (name !== undefined) {
      return effectCall(name, argumentsOf(call));
    }
    if (callee?.type === "MemberExpression") {
      return methodCall(call, callee);
    }
    const error =
      callee?.type === "Identifier"
        ? types.errorClass({ node: callee, scope: call.scope })
        : undefined;
    return error === undefined ? CLEAN : failureOf(`\`${error}()\``);
  };

  const shapeOf = (expression: Sited): Shape => {
    const node = unwrapExpression(expression.node);
    if (node === undefined) {
      return CLEAN;
    }
    const site = { node, scope: expression.scope };
    const readKey = (key: string): Shape => read(nodeAt(node, key), site);
    switch (node.type) {
      case "Identifier": {
        const binding = lookup({ path: [node.name ?? ""], scope: site.scope, meaning: "values" });
        return (binding === undefined ? undefined : shapes.get(binding)) ?? CLEAN;
      }
      case "NewExpression":
        return constructed(site);
      case "CallExpression":
        return callShape(site);
      case "ObjectExpression":
        return objectShape(site);
      case "ArrayExpression": {
        const items = Array.map(nodesAt(node, "elements"), (element) => ({
          node: element,
          scope: site.scope,
        }));
        return Array.some(items, (item) => item.node.type === "SpreadElement")
          ? listOf(joinAll(Array.map(items, elementShape)))
          : tupleShape(items);
      }
      case "MemberExpression": {
        const label = Array.join(namePath(node) ?? [memberName(node) ?? "value"], ".");
        return memberShape(readKey("object"), memberName(node), `\`${label}\``);
      }
      case "ConditionalExpression":
        return joinShapes(readKey("consequent"), readKey("alternate"));
      case "LogicalExpression":
        return joinShapes(node.operator === "&&" ? CLEAN : readKey("left"), readKey("right"));
      case "AssignmentExpression":
        return readKey("right");
      case "SequenceExpression":
        return joinAll(
          Array.map(nodesAt(node, "expressions").slice(-1), (last) => read(last, site)),
        );
      case "AwaitExpression":
        return readKey("argument");
      case "YieldExpression":
        return readKey("argument").effect ?? CLEAN;
      default:
        return CLEAN;
    }
  };

  const learn = (fact: Sited): void => {
    const { node, scope } = fact;
    switch (node.type) {
      case "VariableDeclarator":
        bind(nodeAt(node, "id"), scope, read(node.init, fact));
        return;
      case "AssignmentExpression": {
        const target = at(node.left, fact);
        if (target !== undefined) {
          write(target, read(node.right, fact));
        }
        return;
      }
      case "ForOfStatement": {
        const left = nodeAt(node, "left");
        const target = left?.declarations?.[0]?.id ?? left;
        bind(target, scope, anyMember(read(node.right, fact)));
        return;
      }
      default:
        shapeOf(fact);
        return;
    }
  };

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    changed = false;
    for (const fact of facts) {
      learn(fact);
    }
    if (!changed) {
      break;
    }
  }
  return { shapeOf, calledEffect, effectNameOf };
}
