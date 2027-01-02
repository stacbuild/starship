import { Array, Function, Option, String } from "effect";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AstNode } from "./ast.ts";
import { keyName, programStatements, single, stringValue } from "./ast.ts";
import { parseProgram } from "./law-calls.ts";
import { nearestPackage } from "./package-files.ts";

export type LoadProgram = (path: string) => AstNode | undefined;

type BindingSite = {
  readonly path: string;
  readonly name: string;
};

type ImportLink = {
  readonly specifier: string;
  readonly imported: string | undefined;
};

const RELATIVE = /^\.\.?\//;

const EMITTED_EXTENSION = /\.([cm]?)js(x?)$/;

const SOURCE_SUFFIXES = [".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"];

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export function programLoader(): LoadProgram {
  const programs = new Map<string, AstNode | undefined>();
  return (path) => {
    if (!programs.has(path)) {
      const text = readText(path);
      programs.set(path, text === undefined ? undefined : parseProgram(path, text));
    }
    return programs.get(path);
  };
}

export const resolveModule: {
  (specifier: string): (from: string) => string | undefined;
  (from: string, specifier: string): string | undefined;
} = Function.dual(2, (from: string, specifier: string): string | undefined => {
  if (!RELATIVE.test(specifier)) {
    return undefined;
  }
  const base = resolve(dirname(from), specifier);
  const candidates = [
    base,
    String.replace(EMITTED_EXTENSION, ".$1ts$2")(base),
    ...Array.map(SOURCE_SUFFIXES, (suffix) => `${base}${suffix}`),
  ];
  const found = Option.getOrUndefined(
    Array.findFirst(
      candidates,
      (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true,
    ),
  );
  return found !== undefined && nearestPackage(found)?.dir === nearestPackage(from)?.dir
    ? found
    : undefined;
});

export function importLinks(program: AstNode): ReadonlyMap<string, ImportLink> {
  const links = new Map<string, ImportLink>();
  for (const statement of programStatements(program)) {
    const specifier = stringValue(statement.source) ?? "";
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type" ||
      !RELATIVE.test(specifier)
    ) {
      continue;
    }
    for (const binding of statement.specifiers ?? []) {
      const local = binding?.local?.name;
      if (local === undefined || binding?.importKind === "type") {
        continue;
      }
      if (binding?.type === "ImportNamespaceSpecifier") {
        links.set(local, { specifier, imported: undefined });
      } else {
        const imported =
          binding?.type === "ImportSpecifier" ? keyName(binding.imported) : "default";
        links.set(local, { specifier, imported: imported ?? local });
      }
    }
  }
  return links;
}

export function patternNames(node: AstNode | null | undefined): ReadonlyArray<string> {
  if (node === null || node === undefined) {
    return [];
  }
  switch (node.type) {
    case "Identifier":
      return node.name === undefined ? [] : [node.name];
    case "AssignmentPattern":
      return patternNames(node.left);
    case "RestElement":
      return patternNames(node.argument);
    case "ArrayPattern":
      return Array.flatMap(node.elements ?? [], patternNames);
    case "ObjectPattern":
      return Array.flatMap(node.properties ?? [], (prop) =>
        prop?.type === "RestElement"
          ? patternNames(prop.argument)
          : patternNames(single(prop?.value)),
      );
    default:
      return [];
  }
}

function declaredNames(declaration: AstNode): ReadonlyArray<string> {
  const ids =
    declaration.type === "VariableDeclaration"
      ? Array.map(declaration.declarations ?? [], (declarator) => declarator.id)
      : [declaration.id];
  return Array.flatMap(ids, patternNames);
}

function explicitlyExports(statement: AstNode, name: string): boolean {
  if (statement.exportKind === "type") {
    return false;
  }
  if (statement.type === "ExportDefaultDeclaration") {
    return name === "default";
  }
  if (statement.type === "ExportAllDeclaration") {
    return keyName(single(statement.exported)) === name;
  }
  if (statement.type !== "ExportNamedDeclaration") {
    return false;
  }
  const declaration = single(statement.declaration);
  if (declaration !== undefined) {
    return declaredNames(declaration).includes(name);
  }
  return Array.some(
    statement.specifiers ?? [],
    (entry) => entry?.exportKind !== "type" && keyName(entry?.exported) === name,
  );
}

export const importedSite: {
  (
    name: string,
    load: LoadProgram,
    seen?: ReadonlySet<string>,
  ): (from: string) => BindingSite | undefined;
  (
    from: string,
    name: string,
    load: LoadProgram,
    seen?: ReadonlySet<string>,
  ): BindingSite | undefined;
} = Function.dual(
  (args) => args.length >= 3 && typeof args[2] === "function",
  (
    from: string,
    name: string,
    load: LoadProgram,
    seen: ReadonlySet<string> = new Set(),
  ): BindingSite | undefined => {
    const program = load(from);
    const [head = "", member] = String.split(name, ".");
    const link = program === undefined ? undefined : importLinks(program).get(head);
    const imported = link?.imported ?? member;
    const target = link === undefined ? undefined : resolveModule(from, link.specifier);
    return target === undefined || imported === undefined
      ? undefined
      : exportedSite(target, imported, load, seen);
  },
);

function localSite(
  path: string,
  name: string,
  load: LoadProgram,
  seen: ReadonlySet<string>,
): BindingSite | undefined {
  const program = load(path);
  return program !== undefined && importLinks(program).has(name)
    ? importedSite(path, name, load, seen)
    : { path, name };
}

function statementSite(
  statement: AstNode,
  site: BindingSite,
  load: LoadProgram,
  seen: ReadonlySet<string>,
): BindingSite | undefined {
  const { path, name } = site;
  if (statement.exportKind === "type") {
    return undefined;
  }
  const declaration = single(statement.declaration);
  if (statement.type === "ExportDefaultDeclaration") {
    const local = declaration?.type === "Identifier" ? declaration.name : declaration?.id?.name;
    return name === "default" && local !== undefined
      ? localSite(path, local, load, seen)
      : undefined;
  }
  const source = resolveModule(path, stringValue(statement.source) ?? "");
  if (statement.type === "ExportAllDeclaration") {
    return source === undefined || name === "default" || single(statement.exported) !== undefined
      ? undefined
      : exportedSite(source, name, load, seen);
  }
  if (statement.type !== "ExportNamedDeclaration") {
    return undefined;
  }
  if (declaration !== undefined) {
    return declaredNames(declaration).includes(name) ? site : undefined;
  }
  const specifier = Option.getOrUndefined(
    Array.findFirst(statement.specifiers ?? [], (entry) => keyName(entry?.exported) === name),
  );
  const local = specifier?.exportKind === "type" ? undefined : keyName(specifier?.local);
  if (local === undefined) {
    return undefined;
  }
  if (single(statement.source) === undefined) {
    return localSite(path, local, load, seen);
  }
  return source === undefined ? undefined : exportedSite(source, local, load, seen);
}

export const exportedSite: {
  (
    name: string,
    load: LoadProgram,
    seen: ReadonlySet<string>,
  ): (path: string) => BindingSite | undefined;
  (
    path: string,
    name: string,
    load: LoadProgram,
    seen: ReadonlySet<string>,
  ): BindingSite | undefined;
} = Function.dual(
  4,
  (
    path: string,
    name: string,
    load: LoadProgram,
    seen: ReadonlySet<string>,
  ): BindingSite | undefined => {
    const key = `${path}#${name}`;
    const program = seen.has(key) ? undefined : load(path);
    if (program === undefined) {
      return undefined;
    }
    const visited = new Set([...seen, key]);
    const statements = programStatements(program);
    for (const statement of statements) {
      if (explicitlyExports(statement, name)) {
        return statementSite(statement, { path, name }, load, visited);
      }
    }
    for (const statement of statements) {
      if (statement.type !== "ExportAllDeclaration" || single(statement.exported) !== undefined) {
        continue;
      }
      const found = statementSite(statement, { path, name }, load, visited);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  },
);
