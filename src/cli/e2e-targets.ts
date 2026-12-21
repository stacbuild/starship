import { parseSync } from "oxc-parser";
import type { AstNode } from "../lint/rules/ast.ts";
import { memberAccess, memberName, propertyName, stringLiteralValue } from "../lint/rules/ast.ts";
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
  "head",
  "options",
]);

const ROUTE_FACTORIES: ReadonlySet<string> = new Set([
  "createFileRoute",
  "createLazyFileRoute",
  "createServerFileRoute",
]);

const ROOT_ROUTES: ReadonlySet<string> = new Set(["__root", "/__root"]);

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

type ModuleScope = {
  readonly program: AstNode;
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
  return { program, strings, inits };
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

function isCallOf(node: AstNode, obj: string, props: ReadonlySet<string>): boolean {
  const access = node.type === "CallExpression" ? memberAccess(node.callee) : undefined;
  return access !== undefined && access.obj === obj && props.has(access.prop);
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

function endpointArguments(node: AstNode): ReadonlyArray<AstNode | null> | undefined {
  if (isCallOf(node, "HttpApiEndpoint", ENDPOINT_METHODS)) {
    return callArguments(node);
  }
  const inner = node.type === "CallExpression" ? node.callee : undefined;
  return inner !== null && inner !== undefined && isCallOf(inner, "HttpApiEndpoint", MAKE)
    ? callArguments(node)
    : undefined;
}

export function apiTargets(files: ReadonlyArray<SourceFile>): ReadonlyArray<ApiTarget> {
  return files.flatMap((file) => {
    const scope = scopeOf(file);
    if (scope === undefined) {
      return [];
    }
    let group: string | undefined;
    let topLevel = false;
    const endpoints: Array<{ readonly name: string; readonly path: string }> = [];
    walkAst(scope.program, (node) => {
      if (group === undefined && isCallOf(node, "HttpApiGroup", MAKE)) {
        const [name, options] = callArguments(node);
        group = stringOf(scope, name);
        topLevel = isTopLevel(options);
      }
      const args = endpointArguments(node);
      const name = args === undefined ? undefined : stringOf(scope, args[0]);
      const path = args === undefined ? undefined : stringOf(scope, args[1]);
      if (name !== undefined && path !== undefined) {
        endpoints.push({ name, path });
      }
    });
    return endpoints.map(({ name, path }) => ({
      id: group === undefined ? name : `${group}.${name}`,
      member: group === undefined || topLevel ? undefined : `${group}.${name}`,
      call: topLevel ? name : undefined,
      path,
      file: file.file,
    }));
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
  const tags: Array<string> = [];
  const seen = new Set<AstNode>();
  const visit = (start: AstNode): void => {
    if (seen.has(start)) {
      return;
    }
    seen.add(start);
    walkAst(start, (node) => {
      if (isCallOf(node, "Schema", TAGGED_STRUCT)) {
        const tag = stringOf(scope, callArguments(node)[0]);
        if (tag !== undefined) {
          tags.push(tag);
        }
      }
      const referenced =
        node.type === "Identifier" && node.name !== undefined
          ? scope.inits.get(node.name)
          : undefined;
      if (referenced !== undefined) {
        visit(referenced);
      }
    });
  };
  visit(root);
  return [...new Set(tags)];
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
