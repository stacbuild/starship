import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import {
  classMembers,
  memberAccess,
  propertyName,
  TEST_FILE_PATTERN,
  unwrapTypes,
} from "./rule.ts";

const STATUS_KEY = "httpApiStatus";

const SERVER_FAULT_STATUS = 500;

const TESTKIT_FILE_PATTERN = /\.testkit\.(?:[cm]?[jt]s|[jt]sx)$/i;

type EffectNames = {
  readonly namespaces: Set<string>;
  readonly members: Set<string>;
};

function collectImports(node: AstNode, module: string, member: string, names: EffectNames): void {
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
    } else if (source === subpath && imported === member) {
      names.members.add(local);
    }
  }
}

function namesMember(node: AstNode | undefined, member: string, names: EffectNames): boolean {
  if (node?.type === "Identifier") {
    return names.members.has(node.name ?? "");
  }
  const access = memberAccess(node);
  return access !== undefined && access.prop === member && names.namespaces.has(access.obj);
}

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

function statusRequirement(
  superClass: AstNode | null | undefined,
  schema: EffectNames,
  constants: ReadonlyMap<string, number>,
): string | undefined {
  const declared = unwrapTypes(superClass);
  const factory = declared?.type === "CallExpression" ? unwrapTypes(declared.callee) : undefined;
  if (
    factory?.type !== "CallExpression" ||
    !namesMember(unwrapTypes(factory.callee), "TaggedError", schema)
  ) {
    return undefined;
  }
  const object = unwrapTypes(declared?.arguments?.[2]);
  if (object?.type !== "ObjectExpression") {
    return undefined;
  }
  const property = (object.properties ?? []).find(
    (entry) =>
      entry?.type === "Property" &&
      entry.computed !== true &&
      propertyName(entry.key) === STATUS_KEY,
  );
  if (property === undefined || property === null) {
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
  return classMembers(node).some((member) => {
    const value = typeof member.value === "object" ? unwrapTypes(member.value) : undefined;
    return (
      member.type === "PropertyDefinition" &&
      member.static !== true &&
      member.computed === true &&
      namesMember(unwrapTypes(member.key), "ignore", reporter) &&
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
        "Require `override readonly [ErrorReporter.ignore] = true` on every Schema.TaggedError that declares an httpApiStatus below 500 (or an unreadable dynamic status), so expected client responses never reach the error reporter as crashes while 5xx faults stay reported.",
    },
    schema: [],
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(context.filename) || TESTKIT_FILE_PATTERN.test(context.filename)) {
      return {};
    }
    const schema: EffectNames = { namespaces: new Set(), members: new Set() };
    const reporter: EffectNames = { namespaces: new Set(), members: new Set() };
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
        collectImports(node, "Schema", "TaggedError", schema);
        collectImports(node, "ErrorReporter", "ignore", reporter);
      },
      VariableDeclaration(node) {
        collectNumberConstants(node, constants);
      },
      ClassDeclaration: check,
      ClassExpression: check,
    };
  },
};
