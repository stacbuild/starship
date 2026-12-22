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

function numericLiteral(node: AstNode | null | undefined): number | undefined {
  const inner = unwrapTypes(node);
  return inner?.type === "Literal" && typeof inner.value === "number" ? inner.value : undefined;
}

function httpApiStatusOf(options: AstNode | null | undefined): number | undefined {
  const object = unwrapTypes(options);
  if (object?.type !== "ObjectExpression") {
    return undefined;
  }
  const property = (object.properties ?? []).find(
    (entry) =>
      entry?.type === "Property" &&
      entry.computed !== true &&
      propertyName(entry.key) === STATUS_KEY,
  );
  return property !== undefined && property !== null && typeof property.value === "object"
    ? numericLiteral(property.value)
    : undefined;
}

function clientErrorStatus(
  superClass: AstNode | null | undefined,
  schema: EffectNames,
): number | undefined {
  const declared = unwrapTypes(superClass);
  const factory = declared?.type === "CallExpression" ? unwrapTypes(declared.callee) : undefined;
  if (
    factory?.type !== "CallExpression" ||
    !namesMember(unwrapTypes(factory.callee), "TaggedError", schema)
  ) {
    return undefined;
  }
  const status = httpApiStatusOf(declared?.arguments?.[2]);
  return status !== undefined && status < SERVER_FAULT_STATUS ? status : undefined;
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
        "Require `override readonly [ErrorReporter.ignore] = true` on every Schema.TaggedError that declares an httpApiStatus below 500, so expected client responses never reach the error reporter as crashes while 5xx faults stay reported.",
    },
    schema: [],
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(context.filename) || TESTKIT_FILE_PATTERN.test(context.filename)) {
      return {};
    }
    const schema: EffectNames = { namespaces: new Set(), members: new Set() };
    const reporter: EffectNames = { namespaces: new Set(), members: new Set() };
    const check = (node: AstNode): void => {
      const status = clientErrorStatus(node.superClass, schema);
      if (status === undefined || ignoresReporter(node, reporter)) {
        return;
      }
      context.report({
        node,
        message: effectMessage(
          `\`${propertyName(node.id) ?? "This error"}\` declares \`${STATUS_KEY}: ${status}\` without \`[ErrorReporter.ignore] = true\`, so the reporter records an expected response as a crash.`,
          "starship-effect/http-api-error-reporter-ignore",
        ),
      });
    };
    return {
      ImportDeclaration(node) {
        collectImports(node, "Schema", "TaggedError", schema);
        collectImports(node, "ErrorReporter", "ignore", reporter);
      },
      ClassDeclaration: check,
      ClassExpression: check,
    };
  },
};
