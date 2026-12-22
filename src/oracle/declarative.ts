import { resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import {
  isAstNode,
  keyName,
  list,
  memberName,
  programStatements,
  stringValue,
  unwrap,
  walk,
} from "./ast.ts";
import { parseProgram } from "./law-calls.ts";
import type { LoadProgram } from "./module-links.ts";
import { importedSite, programLoader } from "./module-links.ts";

function importedEffectModule(program: AstNode, module: string): ReadonlySet<string> {
  const names = new Set<string>();
  const subpath = `effect/${module}`;
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }
    const source = stringValue(statement.source);
    if (source !== "effect" && source !== subpath) {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (
        local !== undefined &&
        ((specifier?.type === "ImportSpecifier" && keyName(specifier.imported) === module) ||
          (specifier?.type === "ImportNamespaceSpecifier" && source === subpath))
      ) {
        names.add(local);
      }
    }
  }
  return names;
}

function importedValueNames(program: AstNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (local !== undefined && specifier?.importKind !== "type") {
        names.add(local);
      }
    }
  }
  return names;
}

const HTTP_API_MODULES = new Set([
  "HttpApi",
  "HttpApiEndpoint",
  "HttpApiGroup",
  "HttpApiMiddleware",
  "HttpApiSchema",
  "HttpApiSecurity",
]);

function importedEffectHttpApi(program: AstNode) {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }
    if (stringValue(statement.source) !== "effect/http-api") {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      if (specifier === null || specifier === undefined) {
        continue;
      }
      const local = specifier.local?.name;
      if (local === undefined || specifier.importKind === "type") {
        continue;
      }
      if (
        specifier.type === "ImportSpecifier" &&
        HTTP_API_MODULES.has(keyName(specifier.imported) ?? "")
      ) {
        names.add(local);
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.add(local);
      }
    }
  }
  return { names, namespaces };
}

type DeclarativeScope = {
  readonly schemaNames: ReadonlySet<string>;
  readonly effectNames: ReadonlySet<string>;
  readonly contextNames: ReadonlySet<string>;
  readonly errorReporterNames: ReadonlySet<string>;
  readonly httpApiNames: ReadonlySet<string>;
  readonly httpApiNamespaces: ReadonlySet<string>;
  readonly imported: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  readonly localValues: ReadonlySet<string>;
  readonly isCombinator: (name: string) => boolean;
};

const SCHEMA_METHODS = new Set(["pipe", "check", "annotate"]);

const PREDICATE_FILTERS = new Set(["makeFilter", "makeFilterGroup"]);

const SCHEMA_RUNNER =
  /^(?:is|asserts|(?:decode|encode)(?:Unknown)?(?:Sync|Effect|Promise|Option|Result|Exit))$/;

function memberRoot(node: AstNode | null | undefined): AstNode | undefined {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    current = unwrap(current.object);
  }
  return current;
}

function isHttpApiNamespaceMember(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
): boolean {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    const object = unwrap(current.object);
    if (object?.type === "Identifier") {
      return (
        scope.httpApiNamespaces.has(object.name ?? "") &&
        HTTP_API_MODULES.has(memberName(current) ?? "")
      );
    }
    current = object;
  }
  return false;
}

function isHttpApiCallee(node: AstNode | null | undefined, scope: DeclarativeScope): boolean {
  const inner = unwrap(node);
  if (inner?.type === "CallExpression") {
    return isHttpApiCallee(inner.callee, scope);
  }
  if (isHttpApiNamespaceMember(inner, scope)) {
    return true;
  }
  const root = memberRoot(inner);
  if (root?.type === "Identifier" && scope.httpApiNames.has(root.name ?? "")) {
    return true;
  }
  return inner?.type === "MemberExpression" && isHttpApiCallee(inner.object, scope);
}

function hasDeclarativeMemberProperties(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall: boolean,
): boolean {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    if (
      current.computed === true &&
      !isDeclarativeNode(current.property, scope, inSchemaCall, inHttpApiCall)
    ) {
      return false;
    }
    current = unwrap(current.object);
  }
  return true;
}

function isSchemaCallee(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall: boolean,
): boolean {
  const inner = unwrap(node);
  if (inner?.type === "CallExpression") {
    return isDeclarativeNode(inner, scope, inSchemaCall, inHttpApiCall);
  }
  if (!hasDeclarativeMemberProperties(inner, scope, inSchemaCall, inHttpApiCall)) {
    return false;
  }
  if (isHttpApiNamespaceMember(inner, scope)) {
    return true;
  }
  if (inner?.type === "Identifier" && scope.isCombinator(inner.name ?? "")) {
    return true;
  }
  const root = memberRoot(inner);
  if (PREDICATE_FILTERS.has(memberName(inner) ?? "")) {
    return false;
  }
  if (
    root?.type === "Identifier" &&
    (scope.schemaNames.has(root.name ?? "") || scope.httpApiNames.has(root.name ?? ""))
  ) {
    return true;
  }
  if (inner?.type !== "MemberExpression") {
    return false;
  }
  return (
    (root?.type === "CallExpression" || SCHEMA_METHODS.has(keyName(inner.property) ?? "")) &&
    isDeclarativeNode(inner.object, scope, inSchemaCall, inHttpApiCall)
  );
}

function isPureHelperCall(call: AstNode, scope: DeclarativeScope): boolean {
  const callee = unwrap(call.callee);
  const object = callee?.type === "MemberExpression" ? unwrap(callee.object) : undefined;
  const name = object?.type === "Identifier" ? (object.name ?? "") : "";
  const method = memberName(callee);
  return (
    (scope.effectNames.has(name) && method === "succeed") ||
    (name === "Object" &&
      method === "keys" &&
      !scope.imported.has(name) &&
      !scope.localValues.has(name))
  );
}

function isDeclarativeNode(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall = false,
): boolean {
  const inner = unwrap(node);
  if (inner === undefined) {
    return false;
  }
  const declarative = (child: AstNode | null | undefined): boolean =>
    isDeclarativeNode(child, scope, inSchemaCall, inHttpApiCall);
  switch (inner.type) {
    case "Literal":
      return true;
    case "Identifier":
      return (
        inner.name !== undefined &&
        (scope.schemaNames.has(inner.name) ||
          scope.httpApiNames.has(inner.name) ||
          scope.declared.has(inner.name) ||
          (inSchemaCall && scope.imported.has(inner.name)) ||
          (inHttpApiCall && scope.localValues.has(inner.name)))
      );
    case "TemplateLiteral":
      return (inner.expressions ?? []).every(declarative);
    case "UnaryExpression":
      return (
        (inner.operator === "-" || inner.operator === "+" || inner.operator === "!") &&
        declarative(inner.argument)
      );
    case "MemberExpression":
      return (
        (inner.computed !== true || declarative(inner.property)) &&
        (isHttpApiNamespaceMember(inner, scope) || declarative(inner.object))
      );
    case "ArrayExpression":
      return (inner.elements ?? []).every((element) => element === null || declarative(element));
    case "SpreadElement":
      return declarative(inner.argument);
    case "ObjectExpression":
      return (inner.properties ?? []).every((prop) => {
        if (prop === null) {
          return false;
        }
        if (prop.type === "SpreadElement") {
          return declarative(prop.argument);
        }
        return (
          prop.type === "Property" &&
          prop.method !== true &&
          prop.kind === "init" &&
          (prop.computed !== true || declarative(prop.key)) &&
          declarative(typeof prop.value === "object" ? prop.value : undefined)
        );
      });
    case "NewExpression":
      return (
        unwrap(inner.callee)?.type === "Identifier" &&
        unwrap(inner.callee)?.name === "RegExp" &&
        !scope.imported.has("RegExp") &&
        !scope.localValues.has("RegExp") &&
        (inner.arguments ?? []).every(declarative)
      );
    case "CallExpression": {
      if (inSchemaCall && isPureHelperCall(inner, scope)) {
        return inner.arguments?.length === 1 && declarative(inner.arguments[0]);
      }
      const nextHttpApi = isHttpApiCallee(inner.callee, scope);
      return (
        isSchemaCallee(inner.callee, scope, inSchemaCall, nextHttpApi) &&
        (inner.arguments ?? []).every((arg) => isDeclarativeNode(arg, scope, true, nextHttpApi))
      );
    }
    default:
      return false;
  }
}

function isAbstractPort(superClass: AstNode | null | undefined, scope: DeclarativeScope): boolean {
  const named = unwrap(superClass);
  const factory = named?.type === "CallExpression" ? unwrap(named.callee) : undefined;
  const service = factory?.type === "CallExpression" ? unwrap(factory.callee) : undefined;
  const context = service?.type === "MemberExpression" ? unwrap(service.object) : undefined;
  const id = named?.arguments ?? [];
  return (
    factory?.arguments?.length === 0 &&
    memberName(service) === "Service" &&
    context?.type === "Identifier" &&
    scope.contextNames.has(context.name ?? "") &&
    id.length === 1 &&
    stringValue(id[0]) !== undefined
  );
}

function isErrorReporterIgnoreMember(member: AstNode, scope: DeclarativeScope): boolean {
  if (
    member.type !== "PropertyDefinition" ||
    member.static === true ||
    member.computed !== true ||
    (member.decorators?.length ?? 0) > 0
  ) {
    return false;
  }
  const key = unwrap(member.key);
  const object = key?.type === "MemberExpression" ? unwrap(key.object) : undefined;
  const value = unwrap(isAstNode(member.value) ? member.value : undefined);
  return (
    object?.type === "Identifier" &&
    scope.errorReporterNames.has(object.name ?? "") &&
    memberName(key) === "ignore" &&
    value?.type === "Literal" &&
    typeof value.value === "boolean"
  );
}

function isDeclarativeClass(node: AstNode, scope: DeclarativeScope): boolean {
  const members = isAstNode(node.body) ? list(node.body.body) : [];
  return (
    node.type === "ClassDeclaration" &&
    (node.decorators?.length ?? 0) === 0 &&
    ((isDeclarativeNode(node.superClass, scope, false) &&
      members.every((member) => isErrorReporterIgnoreMember(member, scope))) ||
      (members.length === 0 && isAbstractPort(node.superClass, scope)))
  );
}

function isFunctionValue(node: AstNode | null | undefined): boolean {
  const inner = unwrap(node);
  return inner?.type === "ArrowFunctionExpression" || inner?.type === "FunctionExpression";
}

function appliesSchema(body: AstNode, scope: DeclarativeScope): boolean {
  let applies = false;
  walk(body, (node) => {
    const root = node.type === "MemberExpression" ? memberRoot(node) : undefined;
    applies ||=
      scope.schemaNames.has(root?.name ?? "") && SCHEMA_RUNNER.test(memberName(node) ?? "");
    return !applies;
  });
  return applies;
}

function isSchemaCombinator(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
): node is AstNode {
  const arrow = unwrap(node);
  const body = unwrap(isAstNode(arrow?.body) ? arrow.body : undefined);
  const params = (arrow?.params ?? []).map((param) =>
    param?.type === "Identifier" ? param.name : undefined,
  );
  const reserved = (name: string): boolean =>
    scope.imported.has(name) || name === "Object" || name === "RegExp";
  return (
    arrow?.type === "ArrowFunctionExpression" &&
    arrow.async !== true &&
    body?.type === "CallExpression" &&
    unwrap(body.callee)?.type !== "CallExpression" &&
    !isHttpApiCallee(body.callee, scope) &&
    params.every((name) => name !== undefined && !reserved(name)) &&
    !appliesSchema(body, scope) &&
    isDeclarativeNode(
      body,
      { ...scope, declared: new Set([...scope.declared, ...params.flatMap((name) => name ?? [])]) },
      false,
    )
  );
}

type ModuleBindings = {
  readonly declared: ReadonlySet<string>;
  readonly combinators: ReadonlySet<string>;
};

type ModuleReader = {
  readonly load: LoadProgram;
  readonly modules: Map<string, ModuleBindings>;
};

const NO_BINDINGS: ModuleBindings = { declared: new Set(), combinators: new Set() };

export function declarativeBindings(filePath: string, code: string): ReadonlySet<string> {
  const program = parseProgram(filePath, code);
  if (program === undefined) {
    return NO_BINDINGS.declared;
  }
  const path = resolve(filePath);
  const read = programLoader();
  const load: LoadProgram = (file) => (file === path ? program : read(file));
  return moduleBindings(path, program, { load, modules: new Map() }).declared;
}

function importedCombinator(path: string, name: string, reader: ModuleReader): boolean {
  const site = importedSite(path, name, reader.load);
  const program = site === undefined ? undefined : reader.load(site.path);
  return (
    site !== undefined &&
    program !== undefined &&
    moduleBindings(site.path, program, reader).combinators.has(site.name)
  );
}

function moduleBindings(path: string, program: AstNode, reader: ModuleReader): ModuleBindings {
  const known = reader.modules.get(path);
  if (known !== undefined) {
    return known;
  }
  reader.modules.set(path, NO_BINDINGS);
  const bindings = readBindings(path, program, reader);
  reader.modules.set(path, bindings);
  return bindings;
}

function readBindings(path: string, program: AstNode, reader: ModuleReader): ModuleBindings {
  const declared = new Set<string>();
  const combinators = new Set<string>();
  const localValues = new Set<string>();
  const httpApi = importedEffectHttpApi(program);
  const scope: DeclarativeScope = {
    schemaNames: importedEffectModule(program, "Schema"),
    effectNames: importedEffectModule(program, "Effect"),
    contextNames: importedEffectModule(program, "Context"),
    errorReporterNames: importedEffectModule(program, "ErrorReporter"),
    httpApiNames: httpApi.names,
    httpApiNamespaces: httpApi.namespaces,
    imported: importedValueNames(program),
    declared,
    localValues,
    isCombinator: (name) =>
      combinators.has(name) || (scope.imported.has(name) && importedCombinator(path, name, reader)),
  };
  let allTopLevelDeclarative = true;
  let hasDeclarativeClass = false;
  for (const raw of programStatements(program)) {
    const statement =
      raw.type === "ExportNamedDeclaration" &&
      raw.declaration !== null &&
      raw.declaration !== undefined
        ? raw.declaration
        : raw;
    if (
      statement.type === "ImportDeclaration" ||
      statement.type === "ExportAllDeclaration" ||
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "TSTypeAliasDeclaration" ||
      statement.type === "TSInterfaceDeclaration"
    ) {
      continue;
    }
    if (statement.type === "FunctionDeclaration" || statement.type === "TSDeclareFunction") {
      continue;
    }
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations ?? []) {
        const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
        if (name !== undefined && !isFunctionValue(declarator.init)) {
          localValues.add(name);
        }
        if (name !== undefined && isDeclarativeNode(declarator.init, scope, false)) {
          declared.add(name);
        } else if (
          name !== undefined &&
          statement.kind === "const" &&
          isSchemaCombinator(declarator.init, scope)
        ) {
          declared.add(name);
          combinators.add(name);
        } else if (
          name === undefined ||
          declarator.init === null ||
          declarator.init === undefined
        ) {
          allTopLevelDeclarative = false;
        }
      }
      continue;
    }
    if (statement.type === "ClassDeclaration") {
      const name = statement.id?.type === "Identifier" ? statement.id.name : undefined;
      if (name !== undefined) {
        localValues.add(name);
      }
      if (name !== undefined && isDeclarativeClass(statement, scope)) {
        declared.add(name);
        hasDeclarativeClass = true;
      } else {
        allTopLevelDeclarative = false;
      }
      continue;
    }
    allTopLevelDeclarative = false;
  }
  if (allTopLevelDeclarative && hasDeclarativeClass) {
    declared.add("<module>");
  }
  return { declared, combinators };
}
