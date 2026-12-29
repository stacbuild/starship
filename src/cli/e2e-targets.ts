import { Array, Function, Option, String } from "effect";
import type { AstNode } from "../lint/rules/ast.ts";
import {
  memberName,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "../lint/rules/ast.ts";
import { childNodes, walkAst } from "../lint/rules/branches.ts";
import type { SourceFile } from "./e2e-usage.ts";
import { parseProgram } from "./e2e-usage.ts";

type ApiTarget = {
  readonly id: string;
  readonly member: string | undefined;
  readonly call: string | undefined;
  readonly method: string | undefined;
  readonly path: string;
  readonly file: string;
};

type RouteTarget = {
  readonly path: string;
  readonly file: string;
};

const ENDPOINT_METHODS: ReadonlyMap<string, string> = new Map([
  ["get", "GET"],
  ["query", "QUERY"],
  ["post", "POST"],
  ["put", "PUT"],
  ["patch", "PATCH"],
  ["delete", "DELETE"],
  ["del", "DELETE"],
  ["head", "HEAD"],
  ["options", "OPTIONS"],
]);

const ROUTE_FACTORIES: ReadonlySet<string> = new Set([
  "createFileRoute",
  "createLazyFileRoute",
  "createServerFileRoute",
]);

const ROOT_ROUTES: ReadonlySet<string> = new Set(["__root", "/__root"]);

const EFFECT_MODULE =
  /^(?:effect|effect\/http-api|effect\/unstable\/httpapi|@effect\/platform)(?:\/(HttpApiEndpoint|HttpApiGroup|Schema))?$/;

function topLevelDeclarators(program: AstNode): ReadonlyArray<AstNode> {
  return Array.flatMap(childNodes(program), (statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? Option.getOrUndefined(
            Array.findFirst(childNodes(statement), (child) => child.type === "VariableDeclaration"),
          )
        : statement;
    return declaration?.type === "VariableDeclaration" &&
      "kind" in declaration &&
      declaration.kind === "const"
      ? Array.filter(childNodes(declaration), (child) => child.type === "VariableDeclarator")
      : [];
  });
}

type ImportPaths = ReadonlyMap<string, ReadonlyArray<string>>;

function modulePath(specifier: string): ReadonlyArray<string> {
  const effect = EFFECT_MODULE.exec(specifier);
  return effect === null ? [specifier] : effect[1] === undefined ? [] : [effect[1]];
}

function importPaths(program: AstNode): ImportPaths {
  const paths = new Map<string, ReadonlyArray<string>>();
  for (const statement of childNodes(program)) {
    const source =
      statement.type === "ImportDeclaration" && statement.importKind !== "type"
        ? stringLiteralValue(statement.source)
        : undefined;
    for (const specifier of source === undefined ? [] : (statement.specifiers ?? [])) {
      const local = specifier?.importKind === "type" ? undefined : specifier?.local?.name;
      if (source !== undefined && local !== undefined) {
        const imported =
          specifier?.type === "ImportSpecifier"
            ? [propertyName(specifier.imported) ?? local]
            : specifier?.type === "ImportNamespaceSpecifier"
              ? []
              : ["default"];
        paths.set(local, [...modulePath(source), ...imported]);
      }
    }
  }
  return paths;
}

type ModuleScope = {
  readonly program: AstNode;
  readonly imports: ImportPaths;
  readonly strings: ReadonlyMap<string, string>;
  readonly inits: ReadonlyMap<string, AstNode>;
};

function scopeOf(file: SourceFile): ModuleScope | undefined {
  const program = parseProgram(file);
  if (program === undefined) {
    return undefined;
  }
  const strings = new Map<string, string>();
  const inits = new Map<string, AstNode>();
  for (const declarator of topLevelDeclarators(program)) {
    const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
    const init = declarator.init ?? undefined;
    const value = stringLiteralValue(init);
    if (name !== undefined && init !== undefined) {
      inits.set(name, init);
      if (value !== undefined) {
        strings.set(name, value);
      }
    }
  }
  return { program, imports: importPaths(program), strings, inits };
}

function stringOf(scope: ModuleScope, node: AstNode | null | undefined): string | undefined {
  return (
    stringLiteralValue(node) ??
    (node?.type === "Identifier" && node.name !== undefined
      ? scope.strings.get(node.name)
      : undefined)
  );
}

function callArguments(node: AstNode): ReadonlyArray<AstNode | null> {
  return node.type === "CallExpression" ? (node.arguments ?? []) : [];
}

function calleePath(
  scope: ModuleScope,
  node: AstNode | null | undefined,
): ReadonlyArray<string> | undefined {
  const target = unwrapTypeWrappers(node);
  if (target?.type === "Identifier" && target.name !== undefined) {
    return scope.imports.get(target.name) ?? [target.name];
  }
  const member = target?.type === "MemberExpression" ? memberName(target) : undefined;
  const owner = member === undefined ? undefined : calleePath(scope, target?.object);
  return member === undefined || owner === undefined ? undefined : [...owner, member];
}

function calledMember(scope: ModuleScope, node: AstNode, module: string): string | undefined {
  const path = node.type === "CallExpression" ? calleePath(scope, node.callee) : undefined;
  return path?.length === 2 && path[0] === module ? path[1] : undefined;
}

function isNameOnly(node: AstNode, parent: AstNode | undefined): boolean {
  return (
    parent !== undefined &&
    parent.computed !== true &&
    ((parent.type === "MemberExpression" && parent.property === node) ||
      (parent.type === "Property" && parent.key === node))
  );
}

function walkReferences(
  scope: ModuleScope,
  root: AstNode,
  seen: Set<AstNode>,
  enter: (node: AstNode) => void,
): void {
  if (seen.has(root)) {
    return;
  }
  seen.add(root);
  walkAst(root, (node, ancestors) => {
    enter(node);
    const referenced =
      node.type === "Identifier" && node.name !== undefined && !isNameOnly(node, ancestors.at(-1))
        ? scope.inits.get(node.name)
        : undefined;
    if (referenced !== undefined) {
      walkReferences(scope, referenced, seen, enter);
    }
  });
}

function isTopLevel(options: AstNode | null | undefined): boolean {
  return (
    options?.type === "ObjectExpression" &&
    Array.some(options.properties ?? [], (property) => {
      const value =
        property !== null && typeof property.value === "object" ? property.value : undefined;
      return (
        property?.type === "Property" &&
        property.computed !== true &&
        propertyName(property.key) === "topLevel" &&
        value?.type === "Literal" &&
        value.value === true
      );
    })
  );
}

type EndpointCall = {
  readonly method: string | undefined;
  readonly args: ReadonlyArray<AstNode | null>;
};

function endpointCall(scope: ModuleScope, node: AstNode): EndpointCall | undefined {
  const method = ENDPOINT_METHODS.get(calledMember(scope, node, "HttpApiEndpoint") ?? "");
  if (method !== undefined) {
    return { method, args: callArguments(node) };
  }
  const inner = node.type === "CallExpression" ? unwrapTypeWrappers(node.callee) : undefined;
  if (inner === undefined || calledMember(scope, inner, "HttpApiEndpoint") !== "make") {
    return undefined;
  }
  const rawMethod = stringOf(scope, unwrapTypeWrappers(callArguments(inner)[0]));
  return {
    method: rawMethod === undefined ? undefined : String.toUpperCase(rawMethod),
    args: callArguments(node),
  };
}

function chainedGroup(scope: ModuleScope, call: AstNode): AstNode | undefined {
  const seen = new Set<AstNode>();
  let current: AstNode | undefined = call;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (calledMember(scope, current, "HttpApiGroup") === "make") {
      return current;
    }
    const next: AstNode | null | undefined =
      current.type === "CallExpression"
        ? current.callee
        : current.type === "MemberExpression"
          ? current.object
          : current.type === "Identifier"
            ? scope.inits.get(current.name ?? "")
            : undefined;
    current = unwrapTypeWrappers(next);
  }
  return undefined;
}

type ApiGroup = {
  readonly name: string | undefined;
  readonly topLevel: boolean;
  readonly members: Set<AstNode>;
};

function apiGroups(scope: ModuleScope): ReadonlyArray<ApiGroup> {
  const groups = new Map<AstNode, ApiGroup>();
  const groupOf = (make: AstNode): ApiGroup => {
    const [name, options] = callArguments(make);
    const group = groups.get(make) ?? {
      name: stringOf(scope, name),
      topLevel: isTopLevel(options),
      members: new Set<AstNode>(),
    };
    groups.set(make, group);
    return group;
  };
  walkAst(scope.program, (node) => {
    const make = node.type === "CallExpression" ? chainedGroup(scope, node) : undefined;
    if (make === undefined) {
      return;
    }
    const { members } = groupOf(make);
    for (const argument of make === node ? [] : callArguments(node)) {
      if (argument !== null) {
        walkReferences(scope, argument, new Set(), (member) => {
          members.add(member);
        });
      }
    }
  });
  return [...groups.values()];
}

const NO_GROUP: ApiGroup = { name: undefined, topLevel: false, members: new Set() };

export function apiTargets(files: ReadonlyArray<SourceFile>): ReadonlyArray<ApiTarget> {
  return Array.flatMap(files, (file) => {
    const scope = scopeOf(file);
    if (scope === undefined) {
      return [];
    }
    const groups = apiGroups(scope);
    const [first = NO_GROUP] = groups;
    const fallback = groups.length === 1 ? first : NO_GROUP;
    const targets: Array<ApiTarget> = [];
    walkAst(scope.program, (node) => {
      const endpoint = endpointCall(scope, node);
      const name = stringOf(scope, endpoint?.args[0]);
      const path = stringOf(scope, endpoint?.args[1]);
      if (endpoint === undefined || name === undefined || path === undefined) {
        return;
      }
      const owners = Array.filter(groups, ({ members }) => members.has(node));
      for (const { name: group, topLevel } of owners.length === 0 ? [fallback] : owners) {
        targets.push({
          id: group === undefined ? name : `${group}.${name}`,
          member: group === undefined || topLevel ? undefined : `${group}.${name}`,
          call: topLevel ? name : undefined,
          method: endpoint.method,
          path,
          file: file.file,
        });
      }
    });
    return targets;
  });
}

export function routeTargets(files: ReadonlyArray<SourceFile>): ReadonlyArray<RouteTarget> {
  return Array.flatMap(files, (file) => {
    const scope = scopeOf(file);
    const found: Array<RouteTarget> = [];
    if (scope !== undefined) {
      walkAst(scope.program, (node) => {
        const callee = node.type === "CallExpression" ? node.callee : undefined;
        const path =
          callee?.type === "Identifier" &&
          callee.name !== undefined &&
          ROUTE_FACTORIES.has(callee.name)
            ? stringOf(scope, callArguments(node)[0])
            : undefined;
        if (path !== undefined && !ROOT_ROUTES.has(path)) {
          found.push({ path, file: file.file });
        }
      });
    }
    return found;
  });
}

function unionTags(scope: ModuleScope, root: AstNode): ReadonlyArray<string> {
  const tags = new Set<string>();
  walkReferences(scope, root, new Set(), (node) => {
    const tag =
      calledMember(scope, node, "Schema") === "TaggedStruct"
        ? stringOf(scope, callArguments(node)[0])
        : undefined;
    if (tag !== undefined) {
      tags.add(tag);
    }
  });
  return [...tags];
}

export const unionTargets: {
  (
    name: string,
  ): (
    files: ReadonlyArray<SourceFile>,
  ) => { readonly tags: ReadonlyArray<string>; readonly file: string } | undefined;
  (
    files: ReadonlyArray<SourceFile>,
    name: string,
  ): { readonly tags: ReadonlyArray<string>; readonly file: string } | undefined;
} = Function.dual(
  2,
  (
    files: ReadonlyArray<SourceFile>,
    name: string,
  ): { readonly tags: ReadonlyArray<string>; readonly file: string } | undefined => {
    for (const file of files) {
      const scope = scopeOf(file);
      const init = scope?.inits.get(name);
      if (scope !== undefined && init !== undefined) {
        return { tags: unionTags(scope, init), file: file.file };
      }
    }
    return undefined;
  },
);
