import { Array, Function, Option } from "effect";
import type { AstNode } from "../lint/rules/ast.ts";
import {
  memberName,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "../lint/rules/ast.ts";
import { childNodes, FUNCTION_TYPES, isAstNode } from "../lint/rules/branches.ts";
import { PATH_PARAM } from "./e2e-paths.ts";

export type Ref = {
  readonly node: AstNode;
  readonly scope: ReadonlyArray<AstNode>;
};

export type Param = {
  readonly fn: AstNode;
  readonly fnScope: ReadonlyArray<AstNode>;
  readonly index: number;
};

type Binding =
  | { readonly kind: "values"; readonly refs: ReadonlyArray<Ref> }
  | { readonly kind: "elements"; readonly list: Ref }
  | { readonly kind: "param"; readonly param: Param }
  | { readonly kind: "unknown" };

type Programs = ReadonlyArray<AstNode>;

const UNKNOWN: Binding = { kind: "unknown" };

const MAX_BINDINGS = 8;

const LIST_CALLBACKS: ReadonlySet<string> = new Set(["map", "flatMap", "forEach"]);

const URL_PARTS: ReadonlySet<string> = new Set(["href", "pathname"]);

const TRANSPARENT: ReadonlySet<string> = new Set(["AwaitExpression", "ChainExpression"]);

export function unwrapped(node: AstNode | null | undefined): AstNode | undefined {
  let current = unwrapTypeWrappers(node);
  while (current !== undefined && TRANSPARENT.has(current.type)) {
    current = unwrapTypeWrappers(current.argument ?? current.expression);
  }
  return current;
}

export function argumentsOf(node: AstNode): ReadonlyArray<AstNode> {
  return Array.filter(node.arguments ?? [], (argument) => argument !== null);
}

export const propertyValue: {
  (name: string): (object: AstNode) => AstNode | undefined;
  (object: AstNode, name: string): AstNode | undefined;
} = Function.dual(2, (object: AstNode, name: string): AstNode | undefined => {
  const property = Option.getOrUndefined(
    Array.findLast(
      object.properties ?? [],
      (candidate) =>
        candidate?.type === "Property" &&
        candidate.computed !== true &&
        propertyName(candidate.key) === name,
    ),
  );
  return isAstNode(property?.value) ? property.value : undefined;
});

function isNamed(node: AstNode | null | undefined, name: string): boolean {
  const target = node?.type === "AssignmentPattern" ? node.left : node;
  return target?.type === "Identifier" && target.name === name;
}

function bindsName(pattern: AstNode, name: string): boolean {
  if (pattern.type === "Property") {
    return isAstNode(pattern.value) && bindsName(pattern.value, name);
  }
  return (
    isNamed(pattern, name) || Array.some(childNodes(pattern), (child) => bindsName(child, name))
  );
}

function declarationIn(statement: AstNode): AstNode | undefined {
  return statement.type === "ExportNamedDeclaration"
    ? (statement.declaration ?? undefined)
    : statement;
}

function declared(
  block: AstNode,
  name: string,
  scope: ReadonlyArray<AstNode>,
): Binding | undefined {
  for (const statement of childNodes(block)) {
    const declaration = declarationIn(statement);
    if (declaration?.type === "FunctionDeclaration" && isNamed(declaration.id, name)) {
      return { kind: "values", refs: [{ node: declaration, scope }] };
    }
    const declarators =
      declaration?.type === "VariableDeclaration" ? (declaration.declarations ?? []) : [];
    for (const declarator of declarators) {
      if (
        declarator !== null &&
        declarator.id !== null &&
        declarator.id !== undefined &&
        bindsName(declarator.id, name)
      ) {
        return declaration?.kind === "const" &&
          isNamed(declarator.id, name) &&
          declarator.init !== null &&
          declarator.init !== undefined
          ? { kind: "values", refs: [{ node: declarator.init, scope }] }
          : UNKNOWN;
      }
    }
  }
  return undefined;
}

function imported(programs: Programs, program: AstNode, name: string): Binding | undefined {
  for (const statement of childNodes(program)) {
    const specifier =
      statement.type === "ImportDeclaration"
        ? Option.getOrUndefined(
            Array.findFirst(
              statement.specifiers ?? [],
              (candidate) => candidate?.local?.name === name,
            ),
          )
        : undefined;
    if (specifier !== undefined && specifier !== null) {
      const exportName = propertyName(specifier.imported);
      const found = Array.flatMap(programs, (other) => {
        const binding =
          exportName === undefined || other === program
            ? undefined
            : declared(other, exportName, [other]);
        return binding?.kind === "values" ? binding.refs : [];
      });
      return found.length === 1 ? { kind: "values", refs: found } : UNKNOWN;
    }
  }
  return undefined;
}

function parameter(fn: AstNode, name: string, outer: ReadonlyArray<AstNode>): Binding | undefined {
  const params = fn.params ?? [];
  const index = Option.getOrElse(
    Array.findFirstIndex(params, (param) => param !== null && bindsName(param, name)),
    () => -1,
  );
  const param = params[index];
  if (param === undefined || param === null) {
    return undefined;
  }
  if (!isNamed(param, name)) {
    return UNKNOWN;
  }
  const call = outer.at(-1);
  const list = call?.type === "CallExpression" ? call.callee : undefined;
  return index === 0 &&
    call?.arguments?.[0] === fn &&
    list?.type === "MemberExpression" &&
    LIST_CALLBACKS.has(memberName(list) ?? "") &&
    list.object !== null &&
    list.object !== undefined
    ? { kind: "elements", list: { node: list.object, scope: outer } }
    : { kind: "param", param: { fn, fnScope: outer, index } };
}

function loopVariable(
  loop: AstNode,
  name: string,
  outer: ReadonlyArray<AstNode>,
): Binding | undefined {
  const id = loop.left?.declarations?.[0]?.id;
  if (id === undefined || id === null || !bindsName(id, name)) {
    return undefined;
  }
  return isNamed(id, name) && loop.right !== null && loop.right !== undefined
    ? { kind: "elements", list: { node: loop.right, scope: outer } }
    : UNKNOWN;
}

function bindingAt(
  programs: Programs,
  name: string,
  scope: ReadonlyArray<AstNode>,
): Binding | undefined {
  const node = scope.at(-1);
  if (node === undefined) {
    return undefined;
  }
  if (FUNCTION_TYPES.has(node.type)) {
    return parameter(node, name, scope.slice(0, -1));
  }
  if (node.type === "ForOfStatement") {
    return loopVariable(node, name, scope.slice(0, -1));
  }
  return node.type === "BlockStatement"
    ? declared(node, name, scope)
    : node.type === "Program"
      ? (declared(node, name, scope) ?? imported(programs, node, name))
      : undefined;
}

function bindingOf(programs: Programs, { node, scope }: Ref): Binding {
  for (let depth = scope.length; depth > 0; depth -= 1) {
    const binding = bindingAt(programs, node.name ?? "", scope.slice(0, depth));
    if (binding !== undefined) {
      return binding;
    }
  }
  return UNKNOWN;
}

function returned(fn: AstNode, scope: ReadonlyArray<AstNode>): ReadonlyArray<Ref> {
  const body = isAstNode(fn.body) ? fn.body : undefined;
  if (body === undefined) {
    return [];
  }
  const inside = [...scope, fn];
  return body.type === "BlockStatement"
    ? Array.flatMap(childNodes(body), (statement) =>
        statement.type === "ReturnStatement" &&
        statement.argument !== null &&
        statement.argument !== undefined
          ? [{ node: statement.argument, scope: [...inside, body] }]
          : [],
      )
    : [{ node: body, scope: inside }];
}

export type Values = {
  readonly of: (ref: Ref) => ReadonlyArray<Ref>;
  readonly texts: (ref: Ref) => ReadonlyArray<string>;
  readonly params: (ref: Ref) => ReadonlyArray<Param>;
};

function isConcatenation(node: AstNode | null | undefined): boolean {
  return node?.type === "BinaryExpression" && node.operator === "+";
}

export const isWholeText: {
  (ancestors: ReadonlyArray<AstNode>): (node: AstNode) => boolean;
  (node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean;
} = Function.dual(2, (node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean => {
  const parent = Option.getOrUndefined(
    Array.findLast(ancestors, (ancestor) => unwrapTypeWrappers(ancestor) === ancestor),
  );
  return (
    !isConcatenation(parent) &&
    (isConcatenation(node) ||
      node.type === "TemplateLiteral" ||
      (node.type === "Literal" && typeof node.value === "string"))
  );
});

export function createValues(programs: Programs): Values {
  const resolve = (ref: Ref, depth: number): ReadonlyArray<Ref> => {
    const node = unwrapped(ref.node);
    if (node === undefined || depth > MAX_BINDINGS) {
      return [];
    }
    const at = (child: AstNode | null | undefined): ReadonlyArray<Ref> =>
      child !== null && child !== undefined
        ? resolve({ node: child, scope: ref.scope }, depth)
        : [];
    switch (node.type) {
      case "Identifier": {
        const binding = bindingOf(programs, { node, scope: ref.scope });
        return binding.kind === "values"
          ? Array.flatMap(binding.refs, (value) => resolve(value, depth + 1))
          : binding.kind === "elements"
            ? Array.flatMap(resolve(binding.list, depth + 1), ({ node: list, scope }) =>
                Array.flatMap(list.elements ?? [], (element) =>
                  element === null ? [] : resolve({ node: element, scope }, depth + 1),
                ),
              )
            : [{ node, scope: ref.scope }];
      }
      case "ConditionalExpression":
        return Array.flatMap(
          Array.filter(childNodes(node), (child) => child !== node.test),
          at,
        );
      case "LogicalExpression":
        return [...at(node.left), ...at(node.right)];
      case "MemberExpression": {
        const name = memberName(node) ?? "";
        const owners = at(node.object);
        const values = Array.flatMap(owners, (owner) => {
          const value = propertyValue(owner.node, name);
          return value === undefined ? [] : resolve({ node: value, scope: owner.scope }, depth + 1);
        });
        return URL_PARTS.has(name) && values.length === 0 ? owners : values;
      }
      case "NewExpression":
        return node.callee?.name === "URL" ? at(node.arguments?.[0]) : [];
      case "CallExpression": {
        const callee = unwrapped(node.callee);
        const fns = Array.filter(at(callee), (value) => FUNCTION_TYPES.has(value.node.type));
        const returnedRefs = Array.flatMap(fns, (fn) => returned(fn.node, fn.scope));
        const results = Array.flatMap(returnedRefs, (value) => resolve(value, depth + 1));
        const receiver =
          callee?.type === "MemberExpression" && memberName(callee) === "toString"
            ? at(callee.object)
            : [];
        return [...results, ...receiver, ...Array.flatMap(argumentsOf(node), at)];
      }
      default:
        return [{ node, scope: ref.scope }];
    }
  };

  const piece = (ref: Ref, depth: number): string => {
    const node = unwrapped(ref.node);
    const found =
      node?.type === "CallExpression"
        ? []
        : Array.flatMap(resolve(ref, depth), (value) => {
            const valueText = text(value, depth);
            return valueText === undefined ? [] : [valueText];
          });
    return found.length === 1 ? (found[0] ?? PATH_PARAM) : PATH_PARAM;
  };

  const text = ({ node, scope }: Ref, depth: number): string | undefined => {
    if (
      isConcatenation(node) &&
      node.left !== null &&
      node.left !== undefined &&
      node.right !== null &&
      node.right !== undefined
    ) {
      return (
        piece({ node: node.left, scope }, depth + 1) + piece({ node: node.right, scope }, depth + 1)
      );
    }
    if (node.type !== "TemplateLiteral") {
      return stringLiteralValue(node);
    }
    const holes = Array.filter(childNodes(node), (child) => child.type !== "TemplateElement");
    return Array.join(
      Array.map(node.quasis ?? [], (quasi, index) => {
        const hole = holes[index];
        const filled = hole === undefined ? "" : piece({ node: hole, scope }, depth + 1);
        return `${quasi.value?.cooked ?? quasi.value?.raw ?? ""}${filled}`;
      }),
      "",
    );
  };

  const params = (ref: Ref, depth: number): ReadonlyArray<Param> =>
    Array.flatMap(resolve(ref, depth), (value) => {
      if (value.node.type === "Identifier") {
        const binding = bindingOf(programs, value);
        return binding.kind === "param" ? [binding.param] : [];
      }
      return isConcatenation(value.node) || value.node.type === "TemplateLiteral"
        ? Array.flatMap(childNodes(value.node), (node) =>
            params({ node, scope: value.scope }, depth + 1),
          )
        : [];
    });

  return {
    of: (ref) => resolve(ref, 0),
    texts: (ref) =>
      Array.flatMap(resolve(ref, 0), (value) => {
        const valueText = text(value, 0);
        return valueText === undefined ? [] : [valueText];
      }),
    params: (ref) => params(ref, 0),
  };
}
