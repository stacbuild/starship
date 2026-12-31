import { Array, Option } from "effect";
import type { Binding, BindingScope, Frame, Mutation, Reference } from "./bindings.ts";
import {
  isModuleFrame,
  isPropertyWrite,
  memberName,
  mutationsOf,
  reference,
  walkScopes,
} from "./bindings.ts";
import { bindingVerdict, fieldVerdict, isGlobalCollection } from "./collections.ts";
import { DOMAIN_STATE_WAYS } from "./domain-meta.ts";
import { trackEscapes } from "./escaping.ts";
import { GLOBAL_OBJECTS, runtimeChildren, valueNode } from "./lexical.ts";
import type { EffectFixWay } from "./meta.ts";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { classMembers, propertyName } from "./rule.ts";
import {
  describePureCore,
  pureCoreFile,
  FUNCTION_NODES,
  SCOPE_OPTION_SCHEMA,
  unwrapExpression,
} from "./scope.ts";

type ScopedMutation = {
  readonly mutation: Mutation;
  readonly written: Reference;
  readonly scope: BindingScope;
};

type Finding = {
  readonly node: AstNode;
  readonly detail: string;
  readonly way: EffectFixWay;
};

const READONLY_LOOKUPS: ReadonlySet<string> = new Set(["ReadonlyMap", "ReadonlySet"]);

const CONSUMERS: ReadonlySet<string> = new Set(["from", "fromIterable"]);

const CHAINED_WRITES: ReadonlySet<string> = new Set(["set", "add"]);

function memberKey({ key }: AstNode): string | undefined {
  return key?.type === "PrivateIdentifier" ? `#${key.name ?? ""}` : propertyName(key);
}

function isReadonlyLookup(pattern: AstNode | null | undefined): boolean {
  return READONLY_LOOKUPS.has(
    propertyName(pattern?.typeAnnotation?.typeAnnotation?.typeName) ?? "",
  );
}

function evaluatedNodes(node: AstNode): ReadonlyArray<AstNode> {
  return FUNCTION_NODES.has(node.type)
    ? []
    : [node, ...Array.flatMap(runtimeChildren(node), evaluatedNodes)];
}

function spelled({ root, path }: Reference): string {
  return Array.join([root, ...Array.map(path, (name) => name ?? "[key]")], ".");
}

function framesUpTo(frame: Frame, owner: Frame): ReadonlyArray<AstNode> {
  return frame === owner || frame.outer === undefined
    ? []
    : [frame.node, ...framesUpTo(frame.outer, owner)];
}

function thisFrame(frame: Frame): AstNode {
  return frame.node.type === "ArrowFunctionExpression" && frame.outer !== undefined
    ? thisFrame(frame.outer)
    : frame.node;
}

type Facts = {
  readonly closures: ReadonlySet<AstNode>;
  readonly mutations: Array<ScopedMutation>;
  readonly scopes: Set<BindingScope>;
  readonly statements: Set<AstNode>;
  readonly methods: Map<AstNode, AstNode>;
  readonly classFrames: Set<AstNode>;
  readonly created: Array<AstNode>;
  readonly transient: Set<AstNode>;
  readonly lookups: Map<AstNode, AstNode>;
};

function markTransient(node: AstNode | null | undefined, facts: Facts): void {
  const inner = unwrapExpression(node);
  if (inner !== undefined) {
    facts.transient.add(inner);
  }
}

function collectLookup(owner: AstNode, value: AstNode | null | undefined, facts: Facts): void {
  for (const inner of value === undefined || value === null ? [] : evaluatedNodes(value)) {
    facts.lookups.set(inner, owner);
  }
}

function collectModuleFacts(
  node: AstNode & { readonly readonly?: boolean },
  scope: BindingScope,
  facts: Facts,
): void {
  switch (node.type) {
    case "VariableDeclaration":
      for (const declarator of node.kind === "const" ? (node.declarations ?? []) : []) {
        if (isReadonlyLookup(declarator.id)) {
          collectLookup(declarator, declarator.init, facts);
        }
      }
      break;
    case "PropertyDefinition":
      if (node.readonly === true && isReadonlyLookup(node)) {
        collectLookup(node, valueNode(node), facts);
      }
      break;
    case "SpreadElement":
      for (const child of runtimeChildren(node)) {
        markTransient(child, facts);
      }
      break;
    case "MemberExpression":
      if (!CHAINED_WRITES.has(memberName(node) ?? "")) {
        markTransient(node.object, facts);
      }
      break;
    case "CallExpression":
      if (CONSUMERS.has(propertyName(node.callee?.property) ?? "")) {
        markTransient(node.arguments?.[0], facts);
      }
      break;
    case "NewExpression":
      if (isGlobalCollection(node, scope)) {
        facts.created.push(node);
      }
      break;
    default:
      break;
  }
}

function collectMethods(node: AstNode, facts: Facts): void {
  if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
    for (const member of classMembers(node)) {
      const frame = valueNode(member);
      const frames = frame === undefined || frame === null ? [member] : [member, frame];
      for (const owned of frames) {
        facts.classFrames.add(owned);
        if (member.kind !== "constructor") {
          facts.methods.set(owned, node);
        }
      }
    }
  } else if (node.type === "ObjectExpression") {
    for (const property of node.properties ?? []) {
      const value = property === null ? undefined : valueNode(property);
      if (value?.type === "FunctionExpression") {
        facts.methods.set(value, node);
      }
    }
  }
}

function collectFacts(program: AstNode): Facts {
  const escapes = trackEscapes();
  const facts: Facts = {
    closures: escapes.closures,
    mutations: [],
    scopes: new Set(),
    statements: new Set(),
    methods: new Map(),
    classFrames: new Set(),
    created: [],
    transient: new Set(),
    lookups: new Map(),
  };
  walkScopes(program, (node, scope) => {
    facts.scopes.add(scope);
    escapes.visit(node, scope);
    collectMethods(node, facts);
    if (isModuleFrame(scope.frame)) {
      collectModuleFacts(node, scope, facts);
    }
    const statement =
      node.type === "ExpressionStatement" ? unwrapExpression(node.expression) : undefined;
    if (statement !== undefined) {
      facts.statements.add(statement);
    }
    for (const mutation of mutationsOf(node)) {
      const written = reference(mutation.target, scope);
      if (written !== undefined) {
        facts.mutations.push({ mutation, written, scope });
      }
    }
  });
  return facts;
}

function changesModule(
  { mutation, written }: ScopedMutation,
  binding: Binding,
  facts: Facts,
): boolean {
  if (isPropertyWrite(mutation, written)) {
    return true;
  }
  if (mutation.method === undefined || binding.kind === "import" || binding.kind === "definition") {
    return false;
  }
  const verdict = bindingVerdict(binding, written.path);
  return verdict === "collection" || (verdict === "unknown" && facts.statements.has(mutation.node));
}

function changesInstance({ mutation, written, scope }: ScopedMutation, facts: Facts): boolean {
  const owner = facts.methods.get(thisFrame(scope.frame));
  const [name, ...rest] = written.path;
  if (owner === undefined || written.path.length === 0) {
    return false;
  }
  if (isPropertyWrite(mutation, written)) {
    return true;
  }
  const field = Array.findFirst(
    [...classMembers(owner), ...(owner.properties ?? [])],
    (member) => name !== undefined && member !== null && memberKey(member) === name,
  );
  return (
    Option.isSome(field) &&
    field.value !== null &&
    fieldVerdict(field.value, rest, scope) === "collection"
  );
}

function changesCapture(
  { mutation, written, scope }: ScopedMutation,
  binding: Binding,
  facts: Facts,
): boolean {
  const escapes = Array.some(
    framesUpTo(scope.frame, binding.scope.frame),
    (node) => facts.closures.has(node) || facts.classFrames.has(node),
  );
  return (
    escapes &&
    (mutation.method === undefined ||
      isPropertyWrite(mutation, written) ||
      bindingVerdict(binding, written.path) === "collection")
  );
}

function mutationFinding(found: ScopedMutation, facts: Facts): Finding | undefined {
  const { mutation, written } = found;
  const { binding, root } = written;
  const { node } = mutation;
  const text = `\`${spelled(written)}\``;
  if (root === "this") {
    return changesInstance(found, facts)
      ? { node, detail: `must not change ${text} in a method`, way: DOMAIN_STATE_WAYS.port }
      : undefined;
  }
  if (binding === undefined) {
    return GLOBAL_OBJECTS.has(root) && isPropertyWrite(mutation, written)
      ? { node, detail: `must not change the global ${text}`, way: DOMAIN_STATE_WAYS.port }
      : undefined;
  }
  if (binding.module) {
    return changesModule(found, binding, facts)
      ? {
          node,
          detail: `must not change the module-scope ${text}`,
          way: DOMAIN_STATE_WAYS.compute,
        }
      : undefined;
  }
  return changesCapture(found, binding, facts)
    ? {
        node,
        detail: `must not change ${text} from a closure that outlives the call that created it`,
        way: DOMAIN_STATE_WAYS.port,
      }
    : undefined;
}

function moduleVariables({ names }: BindingScope): ReadonlyArray<Finding> {
  return Array.flatMap([...names.values()], ({ module, kind, name, pattern }) =>
    module && (kind === "let" || kind === "var")
      ? [
          {
            node: pattern,
            detail: `must not declare the module-scope \`${kind} ${name}\``,
            way: DOMAIN_STATE_WAYS.compute,
          },
        ]
      : [],
  );
}

function domainStateFindings(program: AstNode): ReadonlyArray<Finding> {
  const facts = collectFacts(program);
  const changed = new Set<AstNode>();
  const changes = Array.flatMap(facts.mutations, (found) => {
    const finding = mutationFinding(found, facts);
    if (finding === undefined) {
      return [];
    }
    if (found.written.binding !== undefined) {
      changed.add(found.written.binding.node);
    }
    return [finding];
  });
  const collections = Array.flatMap(facts.created, (node) => {
    const lookup = facts.lookups.get(node);
    return facts.transient.has(node) || (lookup !== undefined && !changed.has(lookup))
      ? []
      : [
          {
            node,
            detail: `must not keep a mutable module-scope \`new ${propertyName(node.callee) ?? ""}\``,
            way: DOMAIN_STATE_WAYS.lookup,
          },
        ];
  });
  return [...Array.flatMap([...facts.scopes], moduleVariables), ...collections, ...changes];
}

export const noDomainMutableState: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow state that outlives a call in the domain core (production files of a domain package outside src/repo/** and src/http/**, src/index.* and src/live.* included) in every production file of a shared package, and in src/parsers/** of a vendor package that declares vendor: { parsers: true }: module-scope `let` and `var`, changes to module-scope bindings, module-scope Map, Set, WeakMap, and WeakSet instances, and closures or class methods that change what they captured. A `const` typed ReadonlyMap or ReadonlySet that nothing changes and local accumulators inside one call pass.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = pureCoreFile(context.options, context.filename);
    if (file === undefined) {
      return {};
    }
    return {
      Program(program) {
        for (const { node, detail, way } of domainStateFindings(program)) {
          context.report({
            node,
            message: effectMessage(
              `${describePureCore(file)} ${detail}.`,
              "starship-effect/no-domain-mutable-state",
              way,
            ),
          });
        }
      },
    };
  },
};
