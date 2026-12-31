import { Array, Function } from "effect";
import { resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import { isAstNode, keyName, list, memberName, programStatements, unwrap, walk } from "./ast.ts";
import type { DeclarativeScope } from "./declarative-imports.ts";
import {
  configMember,
  importedEffectHttpApi,
  importedEffectModule,
  importedValueNames,
  isAbstractPort,
  isConfigCodecArgument,
  isConfigDeclaration,
  isErrorReporterIgnoreMember,
  isHttpApiCallee,
  isHttpApiNamespaceMember,
  isImportedConstantPath,
  isStrictValue,
  memberRoot,
  topLevelBindingNames,
} from "./declarative-imports.ts";
import { isStaticLayer } from "./declarative-layers.ts";
import { parseProgram } from "./law-calls.ts";
import type { LoadProgram } from "./module-links.ts";
import { importedSite, programLoader } from "./module-links.ts";

const SCHEMA_METHODS = new Set([
  "pipe",
  "check",
  "annotate",
  "annotateKey",
  "annotateEncoded",
  "describe",
]);

const PREDICATE_FILTERS = new Set(["makeFilter", "makeFilterGroup"]);

const SCHEMA_RUNNER =
  /^(?:is|asserts|make(?:Sync|Option|Effect|Unsafe)?|(?:decode|encode)(?:Unknown)?(?:Sync|Effect|Promise|Option|Result|Exit))$/;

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
  const method = memberName(inner);
  if (
    inner?.type === "MemberExpression" &&
    (method === undefined || PREDICATE_FILTERS.has(method))
  ) {
    return false;
  }
  if (root?.type === "Identifier" && scope.params.has(root.name ?? "")) {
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
      !scope.localBindings.has(name))
  );
}

function isConfigCall(call: AstNode, name: string, scope: DeclarativeScope): boolean {
  return (
    isConfigDeclaration(name) &&
    Array.every(call.arguments ?? [], (arg, index) =>
      isDeclarativeNode(arg, scope, isConfigCodecArgument(name, index)),
    )
  );
}

function isStrictCall(call: AstNode, scope: DeclarativeScope, inSchemaCall: boolean): boolean {
  const callee = unwrap(call.callee);
  const method = memberName(callee) ?? "";
  const receiver = SCHEMA_METHODS.has(method) ? callee?.object : callee;
  return (
    (SCHEMA_METHODS.has(method) || callee?.type === "CallExpression") &&
    isDeclarativeNode(receiver, scope, inSchemaCall) &&
    Array.every(
      call.arguments ?? [],
      (arg) =>
        (method === "pipe" && configMember(arg, scope) === "option") ||
        isDeclarativeNode(arg, scope, false),
    )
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
          (inSchemaCall && (scope.imported.has(inner.name) || scope.params.has(inner.name))) ||
          (inHttpApiCall && scope.localValues.has(inner.name)) ||
          scope.isImportedConstant(inner.name))
      );
    case "TemplateLiteral":
      return Array.every(inner.expressions ?? [], declarative);
    case "UnaryExpression":
      return (
        (inner.operator === "-" || inner.operator === "+" || inner.operator === "!") &&
        declarative(inner.argument)
      );
    case "MemberExpression":
      return (
        (inner.computed !== true || declarative(inner.property)) &&
        (isHttpApiNamespaceMember(inner, scope) ||
          isImportedConstantPath(inner, scope) ||
          declarative(inner.object))
      );
    case "ArrayExpression":
      return Array.every(
        inner.elements ?? [],
        (element) => element === null || declarative(element),
      );
    case "SpreadElement":
      return declarative(inner.argument);
    case "ObjectExpression":
      return Array.every(inner.properties ?? [], (prop) => {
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
        !scope.localBindings.has("RegExp") &&
        Array.every(inner.arguments ?? [], declarative)
      );
    case "CallExpression": {
      if (inSchemaCall && isPureHelperCall(inner, scope)) {
        return inner.arguments?.length === 1 && declarative(inner.arguments[0]);
      }
      const config = configMember(inner.callee, scope);
      if (config !== undefined) {
        return isConfigCall(inner, config, scope);
      }
      if (isStrictValue(inner.callee, scope, inSchemaCall)) {
        return isStrictCall(inner, scope, inSchemaCall);
      }
      const nextHttpApi = isHttpApiCallee(inner.callee, scope);
      return (
        isSchemaCallee(inner.callee, scope, inSchemaCall, nextHttpApi) &&
        Array.every(inner.arguments ?? [], (arg) =>
          isDeclarativeNode(arg, scope, true, nextHttpApi),
        )
      );
    }
    default:
      return false;
  }
}

function isDeclarativeClass(node: AstNode, scope: DeclarativeScope): boolean {
  const members = isAstNode(node.body) ? list(node.body.body) : [];
  return (
    node.type === "ClassDeclaration" &&
    (node.decorators?.length ?? 0) === 0 &&
    ((isDeclarativeNode(node.superClass, scope, false) &&
      Array.every(members, (member) => isErrorReporterIgnoreMember(member, scope))) ||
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
    if (node.type !== "MemberExpression") {
      return !applies;
    }
    const root = memberRoot(node);
    const onSchema =
      scope.schemaNames.has(root?.name ?? "") ||
      root?.type === "CallExpression" ||
      scope.declared.has(root?.name ?? "");
    applies ||=
      onSchema && !isHttpApiCallee(node, scope) && SCHEMA_RUNNER.test(memberName(node) ?? "");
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
  const params = Array.map(arrow?.params ?? [], (param) =>
    param?.type === "Identifier" ? param.name : undefined,
  );
  const reserved = (name: string): boolean =>
    scope.imported.has(name) || name === "Object" || name === "RegExp";
  if (
    arrow?.type !== "ArrowFunctionExpression" ||
    arrow.async === true ||
    body?.type !== "CallExpression" ||
    unwrap(body.callee)?.type === "CallExpression" ||
    isHttpApiCallee(body.callee, scope) ||
    isStrictValue(body, scope, false) ||
    !Array.every(params, (name) => name !== undefined && !reserved(name))
  ) {
    return false;
  }
  const paramSet = new Set(Array.filter(params, (name): name is string => name !== undefined));
  const innerScope: DeclarativeScope = {
    ...scope,
    declared: new Set(Array.filter([...scope.declared], (name) => !paramSet.has(name))),
    params: paramSet,
    isCombinator: (name) => !paramSet.has(name) && scope.isCombinator(name),
  };
  return !appliesSchema(body, innerScope) && isDeclarativeNode(body, innerScope, false);
}

type ModuleBindings = {
  readonly declared: ReadonlySet<string>;
  readonly combinators: ReadonlySet<string>;
  readonly constants: ReadonlySet<string>;
  readonly declarativeOnly: boolean;
};

type ModuleReader = {
  readonly load: LoadProgram;
  readonly modules: Map<string, ModuleBindings>;
  readonly sites: Map<string, ReturnType<typeof importedSite>>;
};

const NO_BINDINGS: ModuleBindings = {
  declared: new Set(),
  combinators: new Set(),
  constants: new Set(),
  declarativeOnly: false,
};

const moduleReader = (load: LoadProgram): ModuleReader => ({
  load,
  modules: new Map(),
  sites: new Map(),
});

export const declarativeBindings: {
  (code: string): (filePath: string) => ReadonlySet<string>;
  (filePath: string, code: string): ReadonlySet<string>;
} = Function.dual(2, (filePath: string, code: string): ReadonlySet<string> => {
  const program = parseProgram(filePath, code);
  if (program === undefined) {
    return NO_BINDINGS.declared;
  }
  const path = resolve(filePath);
  const read = programLoader();
  const load: LoadProgram = (file) => (file === path ? program : read(file));
  return moduleBindings(path, program, moduleReader(load)).declared;
});

export const isDeclarativeModule: {
  (code: string): (filePath: string) => boolean;
  (filePath: string, code: string): boolean;
} = Function.dual(2, (filePath: string, code: string): boolean => {
  const program = parseProgram(filePath, code);
  if (program === undefined) {
    return false;
  }
  const path = resolve(filePath);
  const read = programLoader();
  const load: LoadProgram = (file) => (file === path ? program : read(file));
  return moduleBindings(path, program, moduleReader(load)).declarativeOnly;
});

function siteOf(
  path: string,
  name: string,
  { load, sites }: ModuleReader,
): ReturnType<typeof importedSite> {
  const key = `${path}#${name}`;
  if (!sites.has(key)) {
    sites.set(key, importedSite(path, name, load));
  }
  return sites.get(key);
}

function importsBinding(
  path: string,
  name: string,
  kind: "combinators" | "constants",
  reader: ModuleReader,
): boolean {
  const site = siteOf(path, name, reader);
  const program = site === undefined ? undefined : reader.load(site.path);
  return (
    site !== undefined &&
    program !== undefined &&
    moduleBindings(site.path, program, reader)[kind].has(site.name)
  );
}

function moduleBindings(path: string, program: AstNode, reader: ModuleReader): ModuleBindings {
  const known = reader.modules.get(path);
  if (known !== undefined) {
    return known;
  }
  const bindings = readBindings(path, program, reader);
  reader.modules.set(path, bindings);
  return bindings;
}

function readBindings(path: string, program: AstNode, reader: ModuleReader): ModuleBindings {
  const declared = new Set<string>();
  const combinators = new Set<string>();
  const constants = new Set<string>();
  const strictNames = new Set<string>();
  reader.modules.set(path, { declared, combinators, constants, declarativeOnly: false });
  const localValues = new Set<string>();
  const localBindings = topLevelBindingNames(program);
  const httpApi = importedEffectHttpApi(program);
  const layerNames = importedEffectModule(program, "Layer");
  const scope: DeclarativeScope = {
    schemaNames: importedEffectModule(program, "Schema"),
    effectNames: importedEffectModule(program, "Effect"),
    contextNames: importedEffectModule(program, "Context"),
    errorReporterNames: importedEffectModule(program, "ErrorReporter"),
    configNames: importedEffectModule(program, "Config"),
    httpApiNames: httpApi.names,
    httpApiNamespaces: httpApi.namespaces,
    imported: importedValueNames(program),
    declared,
    params: new Set(),
    localValues,
    localBindings,
    strictNames,
    isCombinator: (name) =>
      combinators.has(name) ||
      (scope.imported.has(name) && importsBinding(path, name, "combinators", reader)),
    isImportedConstant: (name) => importsBinding(path, name, "constants", reader),
  };
  let allTopLevelDeclarative = true;
  let declarativeOnly = true;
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
    if (statement.type === "FunctionDeclaration") {
      declarativeOnly = false;
      continue;
    }
    if (statement.type === "TSDeclareFunction") {
      continue;
    }
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations ?? []) {
        const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
        if (name !== undefined && !isFunctionValue(declarator.init)) {
          localValues.add(name);
        }
        if (
          name !== undefined &&
          (isDeclarativeNode(declarator.init, scope, false) ||
            isStaticLayer(declarator.init, layerNames))
        ) {
          declared.add(name);
          if (statement.kind === "const") {
            constants.add(name);
          }
          if (isStrictValue(declarator.init, scope, false)) {
            strictNames.add(name);
          }
        } else if (
          name !== undefined &&
          statement.kind === "const" &&
          isSchemaCombinator(declarator.init, scope)
        ) {
          declared.add(name);
          combinators.add(name);
        } else {
          declarativeOnly = false;
          if (name === undefined || declarator.init === null || declarator.init === undefined) {
            allTopLevelDeclarative = false;
          }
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
        constants.add(name);
        if (isStrictValue(statement.superClass, scope, false)) {
          strictNames.add(name);
        }
        hasDeclarativeClass = true;
      } else {
        allTopLevelDeclarative = false;
        declarativeOnly = false;
      }
      continue;
    }
    allTopLevelDeclarative = false;
    declarativeOnly = false;
  }
  if (allTopLevelDeclarative && hasDeclarativeClass) {
    declared.add("<module>");
  }
  return { declared, combinators, constants, declarativeOnly };
}
