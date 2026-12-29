import { Array, Function, String } from "effect";
import { join, relative } from "node:path";
import type { AstNode } from "./ast.ts";
import {
  isAstNode,
  isValueWrapper,
  list,
  nodeEntries,
  programStatements,
  single,
  unwrap,
  walk,
} from "./ast.ts";
import type { LoadProgram } from "./module-links.ts";
import { importedSite, importLinks } from "./module-links.ts";

export type OwnedCode = {
  readonly file: string;
  readonly name: string | undefined;
};

export type PackageGraph = {
  readonly isFunction: (code: OwnedCode) => boolean;
  readonly functionsOf: (file: string) => ReadonlyArray<OwnedCode> | undefined;
  readonly reachOf: (caller: OwnedCode) => ReadonlySet<string>;
};

type FileUnits = {
  readonly functions: ReadonlyMap<string, ReadonlyArray<AstNode>>;
  readonly data: ReadonlyMap<string, AstNode>;
  readonly classes: ReadonlyMap<string, AstNode>;
  readonly statements: ReadonlyArray<AstNode>;
};

const FUNCTION_VALUES: ReadonlySet<string> = new Set([
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const TYPE_KEYS: ReadonlySet<string> = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "superTypeParameters",
  "implements",
  "decorators",
]);

const KEYED: ReadonlySet<string> = new Set([
  "Property",
  "MethodDefinition",
  "PropertyDefinition",
  "AccessorProperty",
]);

function declarationOf(statement: AstNode): AstNode {
  return statement.type === "ExportNamedDeclaration" ||
    statement.type === "ExportDefaultDeclaration"
    ? (single(statement.declaration) ?? statement)
    : statement;
}

function isRuntimeStatement(statement: AstNode): boolean {
  return (
    statement.type !== "ImportDeclaration" &&
    statement.type !== "ExportAllDeclaration" &&
    statement.type !== "ExportNamedDeclaration"
  );
}

function classFunctions(node: AstNode): ReadonlyArray<readonly [string, AstNode]> {
  const members = isAstNode(node.body) ? list(node.body.body) : [];
  return Array.flatMap(members, (member) => {
    const value = unwrap(single(member.value));
    const name = member.computed === true ? undefined : member.key?.name;
    return name !== undefined && value !== undefined && FUNCTION_VALUES.has(value.type)
      ? [[`${node.id?.name ?? "<class>"}.${name}`, value] as const]
      : [];
  });
}

function fileUnits(program: AstNode): FileUnits {
  const functions = new Map<string, Array<AstNode>>();
  const data = new Map<string, AstNode>();
  const classes = new Map<string, AstNode>();
  const statements = Array.filter(
    Array.map(programStatements(program), declarationOf),
    isRuntimeStatement,
  );
  const add = (name: string | undefined, node: AstNode): void => {
    if (name !== undefined) {
      functions.set(name, [...(functions.get(name) ?? []), node]);
    }
  };
  for (const statement of statements) {
    if (statement.type === "FunctionDeclaration" && single(statement.body) !== undefined) {
      add(statement.id?.name, statement);
    } else if (statement.type === "VariableDeclaration" && statement.kind === "const") {
      for (const declarator of statement.declarations ?? []) {
        const init = unwrap(declarator.init);
        if (declarator.id?.type !== "Identifier" || init === undefined) {
          continue;
        }
        if (FUNCTION_VALUES.has(init.type)) {
          add(declarator.id.name, init);
        } else {
          data.set(declarator.id.name ?? "", init);
        }
      }
    } else if (statement.type === "ClassDeclaration") {
      classes.set(statement.id?.name ?? "default", statement);
      for (const [name, body] of classFunctions(statement)) {
        add(name, body);
      }
    }
  }
  return { functions, data, classes, statements };
}

function bindPattern(pattern: AstNode | null | undefined, bound: Set<string>): void {
  const node = unwrap(pattern);
  switch (node?.type) {
    case "Identifier":
      bound.add(node.name ?? "");
      return;
    case "ObjectPattern":
      for (const property of node.properties ?? []) {
        bindPattern(
          property?.type === "RestElement" ? property.argument : single(property?.value),
          bound,
        );
      }
      return;
    case "ArrayPattern":
      for (const element of node.elements ?? []) {
        bindPattern(element, bound);
      }
      return;
    case "RestElement":
      bindPattern(node.argument, bound);
      return;
    case "AssignmentPattern":
      bindPattern(node.left, bound);
      return;
    case "TSParameterProperty":
      bindPattern(node.parameter, bound);
      return;
    default:
      return;
  }
}

function bindingsOf(node: AstNode, bound: Set<string>): void {
  switch (node.type) {
    case "VariableDeclarator":
      bindPattern(node.id, bound);
      return;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      bindPattern(node.id, bound);
      for (const param of node.params ?? []) {
        bindPattern(param, bound);
      }
      return;
    case "ClassDeclaration":
    case "ClassExpression":
      bindPattern(node.id, bound);
      return;
    case "CatchClause":
      bindPattern(node.param, bound);
      return;
    default:
      return;
  }
}

type NameScan = {
  readonly unit: AstNode;
  readonly text: AstNode | undefined;
  readonly inData: boolean;
};

function isDataUnitMember(node: AstNode): boolean {
  if (node.type === "MethodDefinition") {
    return true;
  }
  if (node.type === "PropertyDefinition" || node.type === "AccessorProperty") {
    const value = single(node.value);
    return value !== undefined && FUNCTION_VALUES.has(value.type);
  }
  if (node.type !== "Property") {
    return false;
  }
  if (node.method === true || node.kind === "get" || node.kind === "set") {
    return true;
  }
  const value = single(node.value);
  return (
    node.kind === "init" &&
    node.computed !== true &&
    (node.key?.type === "Identifier" || node.key?.type === "PrivateIdentifier") &&
    value !== undefined &&
    FUNCTION_VALUES.has(value.type)
  );
}

function freeNames({ unit, text, inData }: NameScan): ReadonlySet<string> {
  const referenced = new Set<string>();
  const bound = new Set<string>();
  const visit = (node: AstNode | null | undefined, dataScope: boolean): void => {
    if (node === null || node === undefined) {
      return;
    }
    if (isValueWrapper(node)) {
      visit(node.expression, dataScope);
      return;
    }
    if (String.startsWith("TS")(node.type) && node.type !== "TSParameterProperty") {
      return;
    }
    if (dataScope && isDataUnitMember(node)) {
      if (node.computed === true) {
        visit(node.key, true);
      }
      return;
    }
    const nextDataScope = dataScope && !FUNCTION_VALUES.has(node.type);
    bindingsOf(node, bound);
    switch (node.type) {
      case "Identifier":
      case "JSXIdentifier":
        referenced.add(node.name ?? "");
        return;
      case "MemberExpression":
        if (node.object?.type === "Identifier" && node.computed !== true) {
          referenced.add(`${node.object.name ?? ""}.${node.property?.name ?? ""}`);
        }
        visit(node.object, nextDataScope);
        if (node.computed === true) {
          visit(node.property, nextDataScope);
        }
        return;
      case "JSXAttribute":
        visit(single(node.value), nextDataScope);
        return;
      case "JSXMemberExpression":
        visit(node.object, nextDataScope);
        return;
      case "LabeledStatement":
        visit(single(node.body), nextDataScope);
        return;
      case "BreakStatement":
      case "ContinueStatement":
      case "MetaProperty":
        return;
      default:
        break;
    }
    for (const [key, value] of nodeEntries(node)) {
      if (key === "parent" || TYPE_KEYS.has(key) || (key === "key" && KEYED.has(node.type))) {
        continue;
      }
      for (const child of childrenOf(value)) {
        visit(child, nextDataScope);
      }
    }
    if (KEYED.has(node.type) && node.computed === true) {
      visit(node.key, nextDataScope);
    }
  };
  bindingsOf(unit, bound);
  visit(text, inData);
  return new Set(
    Array.filter([...referenced], (name) => !bound.has(String.split(name, ".")[0] ?? "")),
  );
}

function childrenOf(value: unknown): ReadonlyArray<AstNode> {
  const node = single(value);
  if (node !== undefined) {
    return [node];
  }
  return Array.isArray(value) ? Array.flatMap(value, (item: unknown) => childrenOf(item)) : [];
}

export function codeKey({ file, name }: OwnedCode): string {
  return name === undefined ? file : `${file}#${name}`;
}

function functionNames(node: AstNode): ReadonlySet<string> {
  return freeNames({ unit: node, text: single(node.body), inData: false });
}

export function wholeNames(node: AstNode): ReadonlySet<string> {
  return freeNames({ unit: node, text: node, inData: false });
}

function holds(node: AstNode, found: (child: AstNode) => boolean): boolean {
  let held = false;
  walk(node, (child) => {
    held ||= found(child);
    return !held && !FUNCTION_VALUES.has(child.type);
  });
  return held;
}

function holdsFunction(node: AstNode): boolean {
  return holds(node, ({ type }) => type === "FunctionDeclaration" || FUNCTION_VALUES.has(type));
}

function isNamedUnit(statement: AstNode): boolean {
  return (
    (statement.type === "FunctionDeclaration" && statement.id?.name !== undefined) ||
    (statement.type === "VariableDeclaration" &&
      statement.kind === "const" &&
      Array.every(statement.declarations ?? [], ({ id }) => id?.type === "Identifier"))
  );
}

function functionUnits({
  functions,
  data,
  statements,
}: FileUnits): ReadonlyArray<string> | undefined {
  const bodies = Array.filter([...data], ([, init]) => holdsFunction(init));
  return Array.some(
    statements,
    (statement) => !isNamedUnit(statement) && holdsFunction(statement),
  ) || Array.some(bodies, ([, init]) => holds(init, isDataUnitMember))
    ? undefined
    : [...functions.keys(), ...Array.map(bodies, ([name]) => name)];
}

export const packageGraph: {
  (load: LoadProgram): (packageDir: string) => PackageGraph;
  (packageDir: string, load: LoadProgram): PackageGraph;
} = Function.dual(2, (packageDir: string, load: LoadProgram): PackageGraph => {
  const files = new Map<string, FileUnits | undefined>();
  const edges = new Map<string, ReadonlyArray<OwnedCode>>();
  const reachable = new Map<string, ReadonlySet<string>>();

  const unitsOf = (file: string): FileUnits | undefined => {
    if (!files.has(file)) {
      const program = load(join(packageDir, file));
      files.set(file, program === undefined ? undefined : fileUnits(program));
    }
    return files.get(file);
  };

  const isUnit = ({ file, name = "" }: OwnedCode): boolean => {
    const units = unitsOf(file);
    return units?.functions.has(name) === true || units?.data.has(name) === true;
  };

  const resolved = (file: string, names: Iterable<string>): ReadonlyArray<OwnedCode> => {
    const path = join(packageDir, file);
    const program = load(path);
    const links = program === undefined ? undefined : importLinks(program);
    return Array.flatMap([...names], (name) => {
      const site =
        links?.has(String.split(name, ".")[0] ?? "") === true
          ? importedSite(path, name, load)
          : { path, name };
      const code =
        site === undefined
          ? undefined
          : {
              file: String.replaceAll("\\", "/")(relative(packageDir, site.path)),
              name: site.name,
            };
      return code !== undefined && isUnit(code) ? [code] : [];
    });
  };

  const namesOf = ({ file, name }: OwnedCode): ReadonlyArray<string> => {
    const units = unitsOf(file);
    if (units === undefined) {
      return [];
    }
    if (name === undefined) {
      return Array.flatMap(units.statements, (statement) => [...wholeNames(statement)]);
    }
    const functions = units.functions.get(name) ?? [];
    const data = units.data.get(name);
    const declared = units.classes.get(name);
    return [
      ...Array.flatMap(functions, (node) => [...functionNames(node)]),
      ...(data === undefined ? [] : freeNames({ unit: data, text: data, inData: true })),
      ...(declared === undefined ? [] : wholeNames(declared)),
    ];
  };

  const edgesOf = (code: OwnedCode): ReadonlyArray<OwnedCode> => {
    const key = codeKey(code);
    const known = edges.get(key);
    if (known !== undefined) {
      return known;
    }
    const found = resolved(code.file, new Set(namesOf(code)));
    edges.set(key, found);
    return found;
  };

  const reachOf = (start: OwnedCode): ReadonlySet<string> => {
    const cached = reachable.get(codeKey(start));
    if (cached !== undefined) {
      return cached;
    }
    const seen = new Set<string>();
    const queue = [...edgesOf(start)];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (!seen.has(codeKey(next))) {
        seen.add(codeKey(next));
        queue.push(...edgesOf(next));
      }
    }
    reachable.set(codeKey(start), seen);
    return seen;
  };

  return {
    isFunction: ({ file, name = "" }) => unitsOf(file)?.functions.has(name) === true,
    functionsOf: (file) => {
      const units = unitsOf(file);
      const names = units === undefined ? undefined : functionUnits(units);
      return names === undefined ? undefined : Array.map(names, (name) => ({ file, name }));
    },
    reachOf,
  };
});
