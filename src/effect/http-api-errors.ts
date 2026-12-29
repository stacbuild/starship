import { Array, Function, Option, Predicate } from "effect";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { classMembers, memberAccess, propertyName, unwrapTypes } from "./rule.ts";
import { isTestOrTestkit } from "./scope.ts";

const STATUS_KEY = "httpApiStatus";

const SERVER_FAULT_STATUS = 500;

export type EffectNames = {
  readonly module: string;
  readonly namespaces: Set<string>;
  readonly members: Map<string, string>;
};

export const effectNames: {
  (namespaces?: ReadonlyArray<string>): (module: string) => EffectNames;
  (module: string, namespaces?: ReadonlyArray<string>): EffectNames;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (module: string, namespaces: ReadonlyArray<string> = []): EffectNames => ({
    module,
    namespaces: new Set(namespaces),
    members: new Map(),
  }),
);

export const collectImports: {
  (names: EffectNames): (node: AstNode) => void;
  (node: AstNode, names: EffectNames): void;
} = Function.dual(2, (node: AstNode, names: EffectNames): void => {
  const { module } = names;
  const source = propertyName(node.source);
  const subpath = `effect/${module}`;
  if (node.importKind === "type" || (source !== "effect" && source !== subpath)) {
    return;
  }
  for (const specifier of node.specifiers ?? []) {
    const local = specifier?.local?.name;
    if (local === undefined || specifier?.importKind === "type") {
      continue;
    }
    const imported = propertyName(specifier?.imported);
    if (specifier?.type === "ImportNamespaceSpecifier") {
      if (source === subpath) {
        names.namespaces.add(local);
      }
    } else if (source === "effect" && imported === module) {
      names.namespaces.add(local);
    } else if (source === subpath && imported !== undefined) {
      names.members.set(local, imported);
    }
  }
});

export const memberOf: {
  (names: EffectNames): (node: AstNode | null | undefined) => string | undefined;
  (node: AstNode | null | undefined, names: EffectNames): string | undefined;
} = Function.dual(2, (node: AstNode | null | undefined, names: EffectNames): string | undefined => {
  const inner = unwrapTypes(node);
  if (inner?.type === "Identifier") {
    return names.members.get(inner.name ?? "");
  }
  const access = memberAccess(inner);
  return access !== undefined && names.namespaces.has(access.obj) ? access.prop : undefined;
});

function numericValue(
  node: AstNode | null | undefined,
  constants: ReadonlyMap<string, number>,
): number | undefined {
  const inner = unwrapTypes(node);
  if (inner?.type === "Literal" && typeof inner.value === "number") {
    return inner.value;
  }
  return inner?.type === "Identifier" && inner.name !== undefined
    ? constants.get(inner.name)
    : undefined;
}

function collectNumberConstants(node: AstNode, constants: Map<string, number>): void {
  if (node.kind !== "const") {
    return;
  }
  for (const declarator of node.declarations ?? []) {
    const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
    const value = numericValue(declarator.init, constants);
    if (name !== undefined && value !== undefined) {
      constants.set(name, value);
    }
  }
}

const ANNOTATIONS_ARGUMENT: ReadonlyMap<string, number> = new Map([
  ["TaggedError", 2],
  ["Error", 1],
]);

export const httpStatusProperty: {
  (schema: EffectNames): (superClass: AstNode | null | undefined) => AstNode | undefined;
  (superClass: AstNode | null | undefined, schema: EffectNames): AstNode | undefined;
} = Function.dual(
  2,
  (superClass: AstNode | null | undefined, schema: EffectNames): AstNode | undefined => {
    const declared = unwrapTypes(superClass);
    const factory = declared?.type === "CallExpression" ? unwrapTypes(declared.callee) : undefined;
    const constructor =
      factory?.type === "CallExpression" ? memberOf(factory.callee, schema) : undefined;
    const index = ANNOTATIONS_ARGUMENT.get(constructor ?? "");
    const object = index === undefined ? undefined : unwrapTypes(declared?.arguments?.[index]);
    return object?.type === "ObjectExpression"
      ? (Option.getOrUndefined(
          Array.findFirst(
            object.properties ?? [],
            (entry) =>
              entry?.type === "Property" &&
              entry.computed !== true &&
              propertyName(entry.key) === STATUS_KEY,
          ),
        ) ?? undefined)
      : undefined;
  },
);

function statusRequirement(
  superClass: AstNode | null | undefined,
  schema: EffectNames,
  constants: ReadonlyMap<string, number>,
): string | undefined {
  const property = httpStatusProperty(superClass, schema);
  if (property === undefined) {
    return undefined;
  }
  const status =
    typeof property.value === "object" ? numericValue(property.value, constants) : undefined;
  if (status !== undefined && status >= SERVER_FAULT_STATUS) {
    return undefined;
  }
  return status === undefined ? STATUS_KEY : `${STATUS_KEY}: ${status}`;
}

function ignoresReporter(node: AstNode, reporter: EffectNames): boolean {
  return Array.some(classMembers(node), (member) => {
    const value = typeof member.value === "object" ? unwrapTypes(member.value) : undefined;
    return (
      member.type === "PropertyDefinition" &&
      member.static !== true &&
      member.computed === true &&
      memberOf(member.key, reporter) === "ignore" &&
      value?.type === "Literal" &&
      value.value === true
    );
  });
}

export const httpApiErrorReporterIgnore: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require `override readonly [ErrorReporter.ignore] = true` on every Schema.TaggedError and Schema.Error that declares an httpApiStatus below 500 (or an unreadable dynamic status), so expected client responses never reach the error reporter as crashes while 5xx faults stay reported.",
    },
    schema: [],
  },
  create(context) {
    if (isTestOrTestkit(context.filename)) {
      return {};
    }
    const schema = effectNames("Schema");
    const reporter = effectNames("ErrorReporter");
    const constants = new Map<string, number>();
    const check = (node: AstNode): void => {
      const label = statusRequirement(node.superClass, schema, constants);
      if (label === undefined || ignoresReporter(node, reporter)) {
        return;
      }
      context.report({
        node,
        message: effectMessage(
          `\`${propertyName(node.id) ?? "This error"}\` declares \`${label}\` without \`[ErrorReporter.ignore] = true\`, so the reporter records an expected response as a crash.`,
          "starship-effect/http-api-error-reporter-ignore",
        ),
      });
    };
    return {
      ImportDeclaration(node) {
        collectImports(node, schema);
        collectImports(node, reporter);
      },
      VariableDeclaration(node) {
        collectNumberConstants(node, constants);
      },
      ClassDeclaration: check,
      ClassExpression: check,
    };
  },
};
