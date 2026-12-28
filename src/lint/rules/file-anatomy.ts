import { basename, dirname, extname } from "node:path";
import type { WorkspaceGuard } from "../guards.ts";
import { isAllowedWorkspacePath } from "../guards.ts";
import type { AstNode } from "./ast.ts";
import { memberAccess, unwrapTypeWrappers } from "./ast.ts";
import { isAstNode, walkAst } from "./branches.ts";
import type { IoClass, IoSets } from "./io-modules.ts";
import { inTypeContext, isBinding, isReference } from "./bindings.ts";
import { adapterOf, globalIoOf, moduleIoOf, scanIo } from "./io-modules.ts";
import { packageRelative } from "./scope.ts";

export type IoPackages = {
  readonly db: ReadonlyArray<string>;
  readonly http: ReadonlyArray<string>;
};

type DeclarationKind = "service" | "function" | "value" | "type" | "group";

type AdapterIo = Extract<IoClass, "database" | "HTTP">;

type Declaration = {
  readonly names: ReadonlyArray<string>;
  readonly line: number;
  readonly kind: DeclarationKind;
  readonly io: AdapterIo | undefined;
  readonly references: ReadonlySet<string>;
};

type Declared = {
  readonly node: AstNode;
  readonly names: ReadonlyArray<string>;
  readonly kind: DeclarationKind;
};

const MAX_NAMES = 3;

const MAX_GROUPS = 3;

const ADAPTERS: ReadonlyArray<readonly [AdapterIo, "repo" | "http", string]> = [
  ["database", "repo", "database I/O"],
  ["HTTP", "http", "HTTP I/O"],
];

function lineOf(node: AstNode): number {
  return node.loc?.start.line ?? 0;
}

function statementsOf(program: AstNode): ReadonlyArray<AstNode> {
  const body: unknown = program.body;
  return Array.isArray(body) ? body.filter(isAstNode) : [];
}

function isServiceClass(node: AstNode): boolean {
  const outer = unwrapTypeWrappers(node.superClass);
  const inner = outer?.type === "CallExpression" ? unwrapTypeWrappers(outer.callee) : undefined;
  const member =
    inner?.type === "CallExpression" ? memberAccess(unwrapTypeWrappers(inner.callee)) : undefined;
  return member?.obj === "Context" && member.prop === "Service";
}

function isGroupExpression(node: AstNode | null | undefined): boolean {
  let current = unwrapTypeWrappers(node);
  while (current?.type === "CallExpression") {
    const callee = unwrapTypeWrappers(current.callee);
    if (memberAccess(callee)?.obj === "HttpApiGroup") {
      return true;
    }
    current = callee?.type === "MemberExpression" ? unwrapTypeWrappers(callee.object) : undefined;
  }
  return false;
}

function classKind(node: AstNode): DeclarationKind {
  if (isServiceClass(node)) {
    return "service";
  }
  return isGroupExpression(node.superClass) ? "group" : "value";
}

function initKind(init: AstNode | undefined): DeclarationKind {
  switch (init?.type) {
    case "ArrowFunctionExpression":
    case "FunctionExpression":
      return "function";
    case "ClassExpression":
      return classKind(init);
    default:
      return isGroupExpression(init) ? "group" : "value";
  }
}

export function patternNames(pattern: AstNode | null | undefined): ReadonlyArray<string> {
  switch (pattern?.type) {
    case "Identifier":
      return pattern.name === undefined ? [] : [pattern.name];
    case "ObjectPattern":
      return (pattern.properties ?? []).flatMap((property) => {
        const target = property?.type === "RestElement" ? property.argument : property?.value;
        return isAstNode(target) ? patternNames(target) : [];
      });
    case "ArrayPattern":
      return (pattern.elements ?? []).flatMap(patternNames);
    case "AssignmentPattern":
      return patternNames(pattern.left);
    case "RestElement":
      return patternNames(pattern.argument);
    default:
      return [];
  }
}

function ownName(node: AstNode): ReadonlyArray<string> {
  return [node.id?.name ?? "default"];
}

function declaredIn(node: AstNode): ReadonlyArray<Declared> {
  switch (node.type) {
    case "FunctionDeclaration":
    case "TSDeclareFunction":
      return [{ node, names: ownName(node), kind: "function" }];
    case "ClassDeclaration":
      return [{ node, names: ownName(node), kind: classKind(node) }];
    case "VariableDeclaration":
      return (node.declarations ?? []).flatMap((declarator) =>
        declarator === null
          ? []
          : [
              {
                node: declarator,
                names: patternNames(declarator.id),
                kind: initKind(unwrapTypeWrappers(declarator.init)),
              },
            ],
      );
    case "TSTypeAliasDeclaration":
    case "TSInterfaceDeclaration":
      return [{ node, names: ownName(node), kind: "type" }];
    case "TSEnumDeclaration":
      return [{ node, names: ownName(node), kind: "value" }];
    default:
      return [];
  }
}

function topLevelDeclared(statement: AstNode): ReadonlyArray<Declared> {
  if (
    statement.type !== "ExportNamedDeclaration" &&
    statement.type !== "ExportDefaultDeclaration"
  ) {
    return declaredIn(statement);
  }
  const inner = statement.declaration ?? undefined;
  if (inner === undefined) {
    return [];
  }
  const declared = declaredIn(inner);
  return declared.length > 0 || statement.type === "ExportNamedDeclaration"
    ? declared
    : [{ node: inner, names: ["default"], kind: "value" }];
}

function ioLocals(program: AstNode, sets: IoSets): ReadonlyMap<string, AdapterIo> {
  const locals = new Map<string, AdapterIo>();
  for (const use of scanIo(program).modules) {
    const io = use.node.type === "ImportDeclaration" ? moduleIoOf(sets, use) : undefined;
    if (io === "database" || io === "HTTP") {
      for (const specifier of use.node.specifiers ?? []) {
        const name = specifier?.local?.name;
        if (name !== undefined && specifier?.importKind !== "type") {
          locals.set(name, io);
        }
      }
    }
  }
  return locals;
}

type References = {
  readonly all: ReadonlySet<string>;
  readonly values: ReadonlySet<string>;
};

const JSX_COMPONENT = /^[A-Z]/;

function jsxReferenceName(child: AstNode, ancestors: ReadonlyArray<AstNode>): string | undefined {
  if (child.type !== "JSXIdentifier" || child.name === undefined) {
    return undefined;
  }
  const parent = ancestors.at(-1);
  if (parent?.type === "JSXOpeningElement") {
    return JSX_COMPONENT.test(child.name) ? child.name : undefined;
  }
  return parent?.type === "JSXMemberExpression" && parent.object === child ? child.name : undefined;
}

function referencesOf(node: AstNode): References {
  const all = new Set<string>();
  const values = new Set<string>();
  walkAst(node, (child, ancestors) => {
    const jsxName = jsxReferenceName(child, ancestors);
    if (jsxName !== undefined) {
      all.add(jsxName);
      values.add(jsxName);
      return;
    }
    const name = child.type === "Identifier" ? child.name : undefined;
    if (name === undefined || isBinding(child, ancestors) || !isReference(child, ancestors)) {
      return;
    }
    all.add(name);
    if (!inTypeContext(ancestors)) {
      values.add(name);
    }
  });
  return { all, values };
}

function declarationIo(
  declared: Declared,
  values: ReadonlySet<string>,
  locals: ReadonlyMap<string, AdapterIo>,
  sets: IoSets,
): AdapterIo | undefined {
  if (declared.kind === "type") {
    return undefined;
  }
  const scan = scanIo(declared.node);
  const found = new Set<IoClass>([
    ...[...values].flatMap((name) => {
      const io = locals.get(name);
      return io === undefined ? [] : [io];
    }),
    ...scan.modules.flatMap((use) => {
      const io = moduleIoOf(sets, use);
      return io === undefined ? [] : [io];
    }),
    ...scan.globals.map(globalIoOf),
  ]);
  return ADAPTERS.find(([io]) => found.has(io))?.[0];
}

export function fileAnatomy(
  program: AstNode,
  io: IoPackages | undefined,
): ReadonlyArray<Declaration> {
  const sets: IoSets = {
    ormPackages: [...(io?.db ?? [])],
    httpPackages: [...(io?.http ?? [])],
  };
  const locals = ioLocals(program, sets);
  const initial = statementsOf(program).flatMap((statement) =>
    topLevelDeclared(statement).flatMap((declared) => {
      if (declared.names.length === 0) {
        return [];
      }
      const references = referencesOf(declared.node);
      return [
        {
          names: declared.names,
          line: lineOf(declared.node.type === "VariableDeclarator" ? declared.node : statement),
          kind: declared.kind,
          io: declarationIo(declared, references.values, locals, sets),
          references: references.all,
          valueReferences: references.values,
        },
      ];
    }),
  );
  const ioByName = new Map<string, AdapterIo>();
  for (const item of initial) {
    if (item.io !== undefined) {
      for (const name of item.names) {
        ioByName.set(name, item.io);
      }
    }
  }
  const resolved = initial.map((item) => ({ ...item }));
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of resolved) {
      if (item.kind === "type" || item.io !== undefined) {
        continue;
      }
      const found = new Set<AdapterIo>();
      for (const ref of item.valueReferences) {
        const refIo = ioByName.get(ref);
        if (refIo !== undefined) {
          found.add(refIo);
        }
      }
      const propagated = ADAPTERS.find(([kind]) => found.has(kind))?.[0];
      if (propagated !== undefined) {
        item.io = propagated;
        for (const name of item.names) {
          ioByName.set(name, propagated);
        }
        changed = true;
      }
    }
  }
  return resolved.map(({ names, line, kind, io: itemIo, references }) => ({
    names,
    line,
    kind,
    io: itemIo,
    references,
  }));
}

function capped(items: ReadonlyArray<string>, max: number): string {
  const more = items.length - max;
  return [...items.slice(0, max), ...(more > 0 ? [`and ${more} more`] : [])].join(", ");
}

function firstName(declaration: Declaration): string {
  return declaration.names[0] ?? "default";
}

function located(declarations: ReadonlyArray<Declaration>): string {
  return capped(
    declarations.map((declaration) => `${firstName(declaration)} line ${declaration.line}`),
    MAX_NAMES,
  );
}

function kebabCase(name: string): string {
  return name
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

function serviceDiagnosis(declarations: ReadonlyArray<Declaration>): string | undefined {
  const services = declarations.filter((declaration) => declaration.kind === "service");
  return services.length < 2
    ? undefined
    : `It declares ${services.length} Context.Service classes (${located(services)}): move each into its own file: ${capped(
        services.map((service) => `${kebabCase(firstName(service))}.ts`),
        MAX_NAMES,
      )}.`;
}

function adapterDir(rel: string, adapter: "repo" | "http"): string {
  if (rel.startsWith("src/")) {
    return `src/${adapter}/`;
  }
  const at = rel.indexOf("/src/");
  if (at !== -1) {
    return `${rel.slice(0, at)}/src/${adapter}/`;
  }
  const parent = dirname(rel);
  return parent === "." ? `${adapter}/` : `${parent}/${adapter}/`;
}

const ADAPTER_KINDS: ReadonlySet<string> = new Set(["domain", "vendor"]);

function isInsideAdapterDir(rel: string, guard: WorkspaceGuard | undefined): boolean {
  const pkgRel = guard === undefined ? rel : packageRelative(guard, rel);
  return (
    adapterOf(pkgRel) !== undefined ||
    rel.startsWith(adapterDir(rel, "repo")) ||
    rel.startsWith(adapterDir(rel, "http"))
  );
}

function adapterTarget(
  rel: string,
  adapter: "repo" | "http",
  guard: WorkspaceGuard | undefined,
): string | undefined {
  const dir = adapterDir(rel, adapter);
  const candidate = `${dir}${basename(rel, extname(rel))}.ts`;
  return rel.startsWith(dir) || !isAllowedWorkspacePath(guard, candidate) ? undefined : candidate;
}

type IoMove = {
  readonly label: string;
  readonly target: string;
};

const KEEP_PURE = "keep the pure functions where an oracle can own them";

function ioAction(moves: ReadonlyArray<IoMove>, inAdapter: boolean): string {
  if (inAdapter) {
    return "move the pure functions out of this adapter into a module named after their concept, where an oracle can own them";
  }
  const [first, second] = moves;
  if (first === undefined) {
    return `move the I/O into a dedicated adapter module and ${KEEP_PURE}`;
  }
  return second === undefined
    ? `move the I/O into ${first.target} and ${KEEP_PURE}`
    : `move ${moves.map(({ label, target }) => `the ${label} into ${target}`).join(", ")}, and ${KEEP_PURE}`;
}

function mixedIoDiagnosis(
  declarations: ReadonlyArray<Declaration>,
  rel: string,
  guard: WorkspaceGuard | undefined,
): string | undefined {
  if (guard !== undefined && !ADAPTER_KINDS.has(guard.kind)) {
    return undefined;
  }
  const pure = declarations.filter(
    (declaration) =>
      (declaration.kind === "function" || declaration.kind === "value") &&
      declaration.io === undefined,
  );
  const present = ADAPTERS.flatMap(([io, adapter, label]) => {
    const found = declarations.filter((declaration) => declaration.io === io);
    return found.length === 0 ? [] : [{ adapter, label, found }];
  });
  if (pure.length === 0 || present.length === 0) {
    return undefined;
  }
  const mixes = present.map(({ label, found }) => `${label} (${located(found)})`).join(" and ");
  const inAdapter = isInsideAdapterDir(rel, guard);
  const moves = inAdapter
    ? []
    : present.flatMap(({ adapter, label }) => {
        const target = adapterTarget(rel, adapter, guard);
        return target === undefined ? [] : [{ label, target }];
      });
  return `It mixes ${mixes} with pure logic (${located(pure)}): ${ioAction(moves, inAdapter)}.`;
}

function componentsOf(
  declarations: ReadonlyArray<Declaration>,
): ReadonlyArray<ReadonlyArray<Declaration>> {
  const parent = declarations.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    for (let next = parent[root]; next !== undefined && next !== root; next = parent[root]) {
      root = next;
    }
    return root;
  };
  const owner = new Map<string, number>();
  for (const [index, declaration] of declarations.entries()) {
    for (const name of declaration.names) {
      owner.set(name, index);
    }
  }
  for (const [index, declaration] of declarations.entries()) {
    for (const name of declaration.references) {
      const other = owner.get(name);
      if (other !== undefined) {
        parent[find(other)] = find(index);
      }
    }
  }
  const groups = new Map<number, Array<Declaration>>();
  for (const [index, declaration] of declarations.entries()) {
    const root = find(index);
    const group = groups.get(root);
    if (group === undefined) {
      groups.set(root, [declaration]);
    } else {
      group.push(declaration);
    }
  }
  return [...groups.values()].filter((group) => group.length >= 2);
}

function groupsDiagnosis(declarations: ReadonlyArray<Declaration>): string | undefined {
  const groups = componentsOf(declarations);
  if (groups.length < 2) {
    return undefined;
  }
  const listed = groups.map((group) => `{${capped(group.map(firstName), MAX_NAMES)}}`);
  return `It holds ${groups.length} groups that never reference each other: ${capped(listed, MAX_GROUPS)}: move each group into a module named after its concept.`;
}

export function anatomyDiagnosis(
  declarations: ReadonlyArray<Declaration>,
  rel: string,
  guard?: WorkspaceGuard,
): string | undefined {
  return (
    serviceDiagnosis(declarations) ??
    mixedIoDiagnosis(declarations, rel, guard) ??
    groupsDiagnosis(declarations)
  );
}
