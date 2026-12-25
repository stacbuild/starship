import { parseSync } from "oxc-parser";
import type { AstNode } from "../lint/rules/ast.ts";
import {
  memberName,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "../lint/rules/ast.ts";
import { childNodes, isAstNode, walkAst } from "../lint/rules/branches.ts";

const PATH_PARAM = "\u0000";

export type SourceFile = {
  readonly file: string;
  readonly source: string;
};

export type E2eUsage = {
  readonly members: ReadonlySet<string>;
  readonly calls: ReadonlySet<string>;
  readonly strings: ReadonlySet<string>;
};

type ApiTarget = {
  readonly id: string;
  readonly member: string | undefined;
  readonly call: string | undefined;
  readonly path: string;
  readonly file: string;
};

type RouteTarget = {
  readonly path: string;
  readonly file: string;
};

const ENDPOINT_METHODS: ReadonlySet<string> = new Set([
  "get",
  "query",
  "post",
  "put",
  "patch",
  "delete",
  "del",
  "head",
  "options",
]);

const ROUTE_FACTORIES: ReadonlySet<string> = new Set([
  "createFileRoute",
  "createLazyFileRoute",
  "createServerFileRoute",
]);

const ROOT_ROUTES: ReadonlySet<string> = new Set(["__root", "/__root"]);

const EFFECT_MODULE =
  /^(?:effect|effect\/http-api|effect\/unstable\/httpapi|@effect\/platform)(?:\/(HttpApiEndpoint|HttpApiGroup|Schema))?$/;

const ORIGIN = /^[a-z][\d+.a-z-]*:\/\/[^/]*/i;

function parseProgram({ file, source }: SourceFile): AstNode | undefined {
  const parsed = parseSync(file, source);
  const program: unknown = parsed.program;
  return parsed.errors.length > 0 || !isAstNode(program) ? undefined : program;
}

function templatePattern(node: AstNode): string | undefined {
  return node.type === "TemplateLiteral"
    ? (node.quasis ?? [])
        .map((quasi) => quasi.value?.cooked ?? quasi.value?.raw ?? "")
        .join(PATH_PARAM)
    : undefined;
}

export function collectUsage(files: ReadonlyArray<SourceFile>): E2eUsage {
  const members = new Set<string>();
  const calls = new Set<string>();
  const strings = new Set<string>();
  for (const file of files) {
    const program = parseProgram(file);
    if (program === undefined) {
      continue;
    }
    walkAst(program, (node) => {
      const text =
        node.type === "Literal" && typeof node.value === "string"
          ? node.value
          : templatePattern(node);
      if (text !== undefined) {
        strings.add(text);
      }
      const group = node.type === "MemberExpression" ? node.object : undefined;
      const endpoint = node.type === "MemberExpression" ? memberName(node) : undefined;
      const groupName = group?.type === "MemberExpression" ? memberName(group) : undefined;
      if (groupName !== undefined && endpoint !== undefined) {
        members.add(`${groupName}.${endpoint}`);
      }
      const called =
        node.type === "CallExpression" && node.callee?.type === "MemberExpression"
          ? memberName(node.callee)
          : undefined;
      if (called !== undefined) {
        calls.add(called);
      }
    });
  }
  return { members, calls, strings };
}

function topLevelDeclarators(program: AstNode): ReadonlyArray<AstNode> {
  return childNodes(program).flatMap((statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? childNodes(statement).find((child) => child.type === "VariableDeclaration")
        : statement;
    return declaration?.type === "VariableDeclaration" &&
      "kind" in declaration &&
      declaration.kind === "const"
      ? childNodes(declaration).filter((child) => child.type === "VariableDeclarator")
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

function isCallOf(
  scope: ModuleScope,
  node: AstNode,
  module: string,
  members: ReadonlySet<string>,
): boolean {
  const path = node.type === "CallExpression" ? calleePath(scope, node.callee) : undefined;
  return path?.length === 2 && path[0] === module && members.has(path[1] ?? "");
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

const MAKE: ReadonlySet<string> = new Set(["make"]);

function isTopLevel(options: AstNode | null | undefined): boolean {
  return (
    options?.type === "ObjectExpression" &&
    (options.properties ?? []).some((property) => {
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

function endpointArguments(
  scope: ModuleScope,
  node: AstNode,
): ReadonlyArray<AstNode | null> | undefined {
  if (isCallOf(scope, node, "HttpApiEndpoint", ENDPOINT_METHODS)) {
    return callArguments(node);
  }
  const inner = node.type === "CallExpression" ? unwrapTypeWrappers(node.callee) : undefined;
  return inner !== undefined && isCallOf(scope, inner, "HttpApiEndpoint", MAKE)
    ? callArguments(node)
    : undefined;
}

function chainedGroup(scope: ModuleScope, call: AstNode): AstNode | undefined {
  const seen = new Set<AstNode>();
  let current: AstNode | undefined = call;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (isCallOf(scope, current, "HttpApiGroup", MAKE)) {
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
  return files.flatMap((file) => {
    const scope = scopeOf(file);
    if (scope === undefined) {
      return [];
    }
    const groups = apiGroups(scope);
    const [first = NO_GROUP] = groups;
    const fallback = groups.length === 1 ? first : NO_GROUP;
    const targets: Array<ApiTarget> = [];
    walkAst(scope.program, (node) => {
      const args = endpointArguments(scope, node);
      const name = args === undefined ? undefined : stringOf(scope, args[0]);
      const path = args === undefined ? undefined : stringOf(scope, args[1]);
      if (name === undefined || path === undefined) {
        return;
      }
      const owners = groups.filter(({ members }) => members.has(node));
      for (const { name: group, topLevel } of owners.length === 0 ? [fallback] : owners) {
        targets.push({
          id: group === undefined ? name : `${group}.${name}`,
          member: group === undefined || topLevel ? undefined : `${group}.${name}`,
          call: topLevel ? name : undefined,
          path,
          file: file.file,
        });
      }
    });
    return targets;
  });
}

export function routeTargets(files: ReadonlyArray<SourceFile>): ReadonlyArray<RouteTarget> {
  return files.flatMap((file) => {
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

const TAGGED_STRUCT: ReadonlySet<string> = new Set(["TaggedStruct"]);

function unionTags(scope: ModuleScope, root: AstNode): ReadonlyArray<string> {
  const tags = new Set<string>();
  walkReferences(scope, root, new Set(), (node) => {
    const tag = isCallOf(scope, node, "Schema", TAGGED_STRUCT)
      ? stringOf(scope, callArguments(node)[0])
      : undefined;
    if (tag !== undefined) {
      tags.add(tag);
    }
  });
  return [...tags];
}

export function unionTargets(
  files: ReadonlyArray<SourceFile>,
  name: string,
): { readonly tags: ReadonlyArray<string>; readonly file: string } | undefined {
  for (const file of files) {
    const scope = scopeOf(file);
    const init = scope?.inits.get(name);
    if (scope !== undefined && init !== undefined) {
      return { tags: unionTags(scope, init), file: file.file };
    }
  }
  return undefined;
}

function pathSegments(path: string): ReadonlyArray<string> | undefined {
  const bare = path.split(/[?#]/)[0] ?? "";
  const local = bare.replace(ORIGIN, "");
  const rooted = local.startsWith(`${PATH_PARAM}/`) ? local.slice(PATH_PARAM.length) : local;
  if (!rooted.startsWith("/")) {
    return undefined;
  }
  return rooted.replace(/\/+$/, "").split("/").slice(1);
}

function routeSegments(path: string): ReadonlyArray<string> | undefined {
  return pathSegments(path)
    ?.filter((segment) => !segment.startsWith("_") && !/^\(.*\)$/.test(segment))
    .map((segment) => (segment.length > 1 ? segment.replace(/_$/, "") : segment));
}

const isSplat = (segment: string): boolean => segment === "$" || segment === "*";

const isParam = (segment: string): boolean =>
  segment.length > 1 && (segment.startsWith(":") || segment.startsWith("$"));

function segmentsMatch(target: ReadonlyArray<string>, used: ReadonlyArray<string>): boolean {
  for (const [index, segment] of target.entries()) {
    if (isSplat(segment) && index === target.length - 1) {
      return used.length >= index;
    }
    const actual = used[index];
    if (actual === undefined || !(isParam(segment) ? actual.length > 0 : actual === segment)) {
      return false;
    }
  }
  return used.length === target.length;
}

export function pathCovered(
  target: string,
  strings: ReadonlySet<string>,
  kind: "api" | "route",
): boolean {
  const wanted = kind === "route" ? routeSegments(target) : pathSegments(target);
  if (wanted === undefined) {
    return false;
  }
  for (const text of strings) {
    const used = pathSegments(text);
    if (used !== undefined && segmentsMatch(wanted, used)) {
      return true;
    }
  }
  return false;
}
