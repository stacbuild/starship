import { Array, Option, String } from "effect";
import type { AstNode } from "../src/oracle/ast.ts";
import { childNodes, keyName, list, memberName, stringValue, unwrap } from "../src/oracle/ast.ts";
import type { Check, PackageDir } from "./checks.ts";
import { BRANCHES, check, inspect, LOOPS } from "./checks.ts";
import type { Binding, Located, Scopes } from "./scopes.ts";
import { field, isPropertyKey, rootOf, scopesIn } from "./scopes.ts";
import type { SourceFile, Tree } from "./source.ts";
import { calledName, isFunction, nodesOf, place, productionFiles, readText } from "./source.ts";

const ADAPTER = /\/src\/(?:repo|http)\//;
const WIRING = /\/src\/(?:index|live)\.[cm]?tsx?$/;

const RUNTIME_MODULES =
  /^(?:(?:Scoped)?Cache|RateLimiter|Stream|Schedule|Scheduler|Config(?:Provider)?|(?:Synchronized|Scoped|Subscription|Mutable|Rc|Layer|Tx)?Ref|(?:Tx)?Queue|(?:Tx|Partitioned)?Semaphore|(?:Tx)?PubSub|Scope|Fiber(?:Handle|Map|Set)?|(?:Tx)?Deferred|Latch|Mutable(?:HashMap|HashSet|List)|Tx\w+|RcMap|LayerMap|Resource|Pool|ManagedRuntime|Runtime)$/;
const RUNTIME_MEMBERS: ReadonlyMap<string, RegExp> = new Map([
  [
    "Effect",
    /^(?:sleep|delay|timeout\w*|retry\w*|repeat\w*|schedule\w*|cached\w*|once|fork\w*|make(?:Semaphore|Latch)|acquire\w*|addFinalizer|run[A-Z]\w*)$/,
  ],
  ["Clock", /^sleep$/],
  ["Layer", /^(?:scoped\w*|unwrapScoped|effectDiscard|launch)$/],
]);
const AMBIENT: ReadonlySet<string> = new Set([
  "Bun",
  "Deno",
  "crypto",
  "globalThis",
  "process",
  "setInterval",
  "setTimeout",
]);
const COLLECTIONS: ReadonlySet<string> = new Set(["Map", "Set", "WeakMap", "WeakSet"]);
const MUTABLE_TYPES: ReadonlySet<string> = new Set([...COLLECTIONS, "Array"]);
const MUTATORS: ReadonlySet<string> = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

function coreFiles(tree: Tree, dir: string): ReadonlyArray<string> {
  return Array.filter(
    productionFiles(tree, dir),
    (file) => !ADAPTER.test(file) && !WIRING.test(file),
  );
}

export function wiringFiles({ tree, dir }: PackageDir): ReadonlyArray<string> {
  return Array.filter(productionFiles(tree, dir), (file) => WIRING.test(file));
}

function specifierOf(node: AstNode): string | undefined {
  switch (node.type) {
    case "ExportAllDeclaration":
    case "ExportNamedDeclaration":
    case "ImportDeclaration":
    case "ImportExpression":
      return stringValue(node.source);
    case "TSImportType":
      return stringValue(field(node, "source") ?? field(node, "argument"));
    case "CallExpression":
      return calledName(node) === "require" ? stringValue(node.arguments?.[0]) : undefined;
    default:
      return undefined;
  }
}

function moduleProblem(
  specifier: string,
  names: ReadonlyArray<string>,
  banned: ReadonlyArray<string>,
): string | undefined {
  if (/^[.#]/.test(specifier)) {
    return undefined;
  }
  if (String.startsWith("@acme/")(specifier)) {
    return Array.some(
      banned,
      (name) => specifier === name || String.startsWith(`${name}/`)(specifier),
    )
      ? `imports ${specifier}, which holds runtime state or reporting`
      : undefined;
  }
  const effectNames = specifier === "effect" ? names : [String.replace(/^effect\//, "")(specifier)];
  if (specifier === "effect" || /^effect\/[A-Z]\w*$/.test(specifier)) {
    const runtime = Array.filter(effectNames, (name) => RUNTIME_MODULES.test(name));
    return runtime.length === 0
      ? undefined
      : `imports ${Array.join(runtime, ", ")} from ${specifier}`;
  }
  if (specifier === "effect/crypto") {
    const others = Array.filter(names, (name) => name !== "SecureRandom");
    return others.length === 0 && names.length > 0
      ? undefined
      : `imports ${Array.join(others, ", ")} from effect/crypto`;
  }
  return ["effect/encoding", "effect/schema"].includes(specifier)
    ? undefined
    : `imports ${specifier}`;
}

function importProblems(source: SourceFile, banned: ReadonlyArray<string>): ReadonlyArray<string> {
  return Array.flatMap(nodesOf(source.program), (node) => {
    const specifier = specifierOf(node);
    const names = Array.flatMap(node.specifiers ?? [], (entry) => {
      const name = keyName(entry?.imported ?? entry?.local);
      return name === undefined ? [] : [name];
    });
    const problem = specifier === undefined ? undefined : moduleProblem(specifier, names, banned);
    return problem === undefined ? [] : [`${place(source, node)} ${problem}`];
  });
}

function effectModuleOf(source: SourceFile, node: AstNode | null | undefined): string | undefined {
  const inner = unwrap(node);
  if (inner?.type === "MemberExpression") {
    return memberName(inner);
  }
  const specifiers = Array.flatMap(nodesOf(source.program), (entry) =>
    entry.type === "ImportDeclaration" ? (entry.specifiers ?? []) : [],
  );
  const imported = Array.findFirst(
    specifiers,
    (entry) => entry?.local?.name !== undefined && entry.local.name === inner?.name,
  );
  return Option.getOrUndefined(imported)?.imported?.name ?? inner?.name;
}

function runtimeProblems(source: SourceFile): ReadonlyArray<string> {
  return Array.flatMap(nodesOf(source.program), (node) => {
    const names =
      node.type === "MemberExpression"
        ? [memberName(node) ?? ""]
        : node.type === "VariableDeclarator" && node.id?.type === "ObjectPattern"
          ? Array.map(node.id.properties ?? [], (property) => keyName(property?.key) ?? "")
          : [];
    const owner = names.length === 0 ? undefined : (node.object ?? unwrap(node.init));
    const module = owner === undefined ? "" : (effectModuleOf(source, owner) ?? "");
    const isNested = unwrap(owner)?.type === "MemberExpression";
    return Array.flatMap(names, (name) =>
      (RUNTIME_MEMBERS.get(module)?.test(name) ?? false) ||
      (isNested && RUNTIME_MODULES.test(module))
        ? [`${place(source, node)} uses ${module}.${name}`]
        : [],
    );
  });
}

function ambientProblems(source: SourceFile): ReadonlyArray<string> {
  const scopes = scopesIn(source.program);
  const { nodes } = scopes;
  const imported = new Set(
    Array.flatMap(nodes, ({ node }) =>
      node.type === "ImportDeclaration"
        ? Array.map(node.specifiers ?? [], (entry) => entry?.local?.name ?? "")
        : [],
    ),
  );
  return Array.flatMap(nodes, (located) => {
    const { node, around } = located;
    const name = node.type === "Identifier" ? (node.name ?? "") : "";
    const isUse =
      AMBIENT.has(name) &&
      !imported.has(name) &&
      !isPropertyKey(located) &&
      !/^TS/.test(around.at(-1)?.type ?? "") &&
      scopes.binding(located, name) === undefined;
    const isEnv = node.type === "MemberExpression" && node.object?.type === "MetaProperty";
    return isUse || isEnv ? [`${place(source, node)} reads ${isEnv ? "import.meta" : name}`] : [];
  });
}

export function pureCore({
  tree,
  dir,
  banned,
}: PackageDir & { readonly banned: ReadonlyArray<string> }): Check {
  const manifest = `${dir}/package.json`;
  const core = coreFiles(tree, dir);
  return check(`the core of ${dir} imports no runtime, state, or third-party module`, [
    ...inspect(tree, core, (source) => [
      ...importProblems(source, banned),
      ...runtimeProblems(source),
    ]),
    ...inspect(tree, productionFiles(tree, dir), ambientProblems),
    ...Array.flatMap([...banned, "@sentry/"], (name) =>
      tree.files.includes(manifest) && String.includes(`"${name}`)(readText(tree, manifest))
        ? [`${manifest} depends on ${name}`]
        : [],
    ),
  ]);
}

function isCollection(node: AstNode | undefined): boolean {
  return node?.type === "NewExpression" && COLLECTIONS.has(rootOf(node.callee)?.name ?? "");
}

function isMutable(scopes: Scopes, { init, declaration, scope }: Binding, depth = 0): boolean {
  if (init?.type === "Identifier" && depth < 5) {
    const source = scopes.binding({ node: declaration, around: [scope] }, init.name ?? "");
    return source !== undefined && isMutable(scopes, source, depth + 1);
  }
  return (
    isCollection(init) ||
    init?.type === "ArrayExpression" ||
    init?.type === "ObjectExpression" ||
    (init?.type === "CallExpression" && rootOf(init.callee)?.name === "Array")
  );
}

type Mutation = { readonly target: AstNode; readonly isDirect: boolean };

function mutationOf(node: AstNode): Mutation | undefined {
  const assigned =
    node.type === "AssignmentExpression"
      ? unwrap(node.left)
      : node.type === "UpdateExpression" ||
          (node.type === "UnaryExpression" && node.operator === "delete")
        ? unwrap(node.argument)
        : undefined;
  if (assigned !== undefined) {
    const target = rootOf(assigned);
    return target === undefined ? undefined : { target, isDirect: true };
  }
  const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
  const target = MUTATORS.has(memberName(callee) ?? "") ? rootOf(callee) : undefined;
  return target === undefined ? undefined : { target, isDirect: false };
}

function isCastReceiver(node: AstNode): boolean {
  const receiver = unwrap(node.callee)?.object;
  return (
    receiver !== undefined &&
    receiver !== null &&
    Array.some(nodesOf(receiver), ({ type }) =>
      ["TSAsExpression", "TSTypeAssertion"].includes(type),
    )
  );
}

function mutationProblem(scopes: Scopes, located: Located): string | undefined {
  const mutation = mutationOf(located.node);
  if (mutation === undefined) {
    return undefined;
  }
  const { target, isDirect } = mutation;
  const name = target.name ?? "this";
  const binding = scopes.binding(located, name);
  if (binding === undefined) {
    return isDirect ? `changes ${name}, which outlives the call` : undefined;
  }
  if (binding.isParameter) {
    const isRebound = unwrap(located.node.left ?? located.node.argument)?.type === "Identifier";
    return (isDirect && !isRebound) || isCastReceiver(located.node)
      ? `changes its parameter ${name}`
      : undefined;
  }
  if (!isDirect && !isMutable(scopes, binding)) {
    return undefined;
  }
  const isShared =
    binding.scope.type === "Program" ||
    (Array.some(located.around.slice(located.around.indexOf(binding.scope) + 1), isFunction) &&
      scopes.outlives(located, binding.scope));
  return isShared ? `changes ${name}, which outlives the call` : undefined;
}

function isReadonlyTable(located: Located): boolean {
  const holder = located.around.at(-1);
  const annotation =
    holder?.type === "VariableDeclarator" ? field(holder.id, "typeAnnotation") : undefined;
  const type = field(annotation, "typeAnnotation");
  return /^Readonly(?:Map|Set)$/.test(field(type, "typeName")?.name ?? "");
}

function stateProblems(source: SourceFile): ReadonlyArray<string> {
  const scopes = scopesIn(source.program);
  return Array.flatMap(scopes.nodes, (located) => {
    const { node, around } = located;
    const isModuleScope = !Array.some(around, isFunction);
    const problems = [
      ...(isModuleScope && node.type === "VariableDeclaration" && node.kind !== "const"
        ? [`declares a module-level ${node.kind}`]
        : []),
      ...(isModuleScope && isCollection(node) && !isReadonlyTable(located)
        ? ["keeps a module-level mutable collection"]
        : []),
      ...Option.toArray(Option.fromUndefinedOr(mutationProblem(scopes, located))),
    ];
    return Array.map(problems, (problem) => `${place(source, node)} ${problem}`);
  });
}

export function statelessPackage({ tree, dir }: PackageDir): Check {
  return check(
    `no function of ${dir} keeps state between calls or changes its parameters`,
    inspect(tree, productionFiles(tree, dir), stateProblems),
  );
}

function mutableTypesIn(
  source: SourceFile,
  aliases: ReadonlyMap<string, AstNode>,
  node: AstNode,
  seen: ReadonlySet<string>,
): ReadonlyArray<string> {
  if (isFunction(node)) {
    return [];
  }
  const inner = (next: AstNode, known = seen): ReadonlyArray<string> =>
    Array.flatMap(childNodes(next), (child) => mutableTypesIn(source, aliases, child, known));
  if (node.type === "TSTypeOperator" && node.operator === "readonly") {
    const held = field(node, "typeAnnotation");
    return held === undefined ? [] : inner(held);
  }
  if (node.type === "TSArrayType") {
    return [`${place(source, node)} has a mutable array type`, ...inner(node)];
  }
  const reference = node.type === "TSTypeReference" ? field(node, "typeName") : undefined;
  const name = reference?.name ?? field(reference, "right")?.name ?? "";
  const alias = seen.has(name) ? undefined : aliases.get(name);
  return [
    ...(reference !== undefined && MUTABLE_TYPES.has(name)
      ? [`${place(source, node)} has the mutable type ${name}`]
      : []),
    ...(alias === undefined
      ? []
      : mutableTypesIn(source, aliases, alias, new Set([...seen, name]))),
    ...inner(node),
  ];
}

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
]);

function signatureProblems(source: SourceFile): ReadonlyArray<string> {
  const nodes = nodesOf(source.program);
  const aliases = new Map(
    Array.flatMap(nodes, (node) =>
      TYPE_DECLARATIONS.has(node.type) ? [[node.id?.name ?? "", node] as const] : [],
    ),
  );
  const roots = Array.flatMap(nodes, (node): ReadonlyArray<AstNode | null | undefined> => {
    if (isFunction(node)) {
      return [
        ...Array.map(node.params ?? [], (param) =>
          field(param?.type === "AssignmentPattern" ? param.left : param, "typeAnnotation"),
        ),
        field(node, "returnType"),
      ];
    }
    if (node.type === "ExportNamedDeclaration") {
      const { declaration } = node;
      return TYPE_DECLARATIONS.has(declaration?.type ?? "")
        ? [declaration]
        : Array.map(declaration?.declarations ?? [], ({ id }) => field(id, "typeAnnotation"));
    }
    const isPort = node.type === "CallExpression" && rootOf(node.callee)?.name === "Context";
    return isPort ? [field(node, "typeArguments"), field(node, "typeParameters")] : [];
  });
  const mutableSchemas = Array.filter(nodes, (node) =>
    ["mutable", "mutableKey"].includes(calledName(node) ?? ""),
  );
  return [
    ...Array.flatMap(roots, (root) =>
      root === undefined || root === null ? [] : mutableTypesIn(source, aliases, root, new Set()),
    ),
    ...Array.map(mutableSchemas, (node) => `${place(source, node)} declares a mutable schema`),
  ];
}

export function immutableSignatures({ tree, dir }: PackageDir): Check {
  return check(
    `the signatures of ${dir} hold no mutable collection`,
    Array.dedupe(
      inspect(tree, [...coreFiles(tree, dir), ...wiringFiles({ tree, dir })], signatureProblems),
    ),
  );
}

export function wiringOnly({ tree, dir }: PackageDir): Check {
  return check(
    `src/index.ts and src/live.ts of ${dir} only wire Layers`,
    inspect(tree, wiringFiles({ tree, dir }), (source) =>
      Array.flatMap(nodesOf(source.program), (node) =>
        (isFunction(node) && field(node, "body")?.type === "BlockStatement") ||
        BRANCHES.has(node.type) ||
        LOOPS.has(node.type)
          ? [`${place(source, node)} adds a function body, branch, or loop`]
          : [],
      ),
    ),
  );
}

export function statementsOf(source: SourceFile): ReadonlyArray<AstNode> {
  return list(source.program.body);
}
