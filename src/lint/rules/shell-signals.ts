import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { matchModulePattern, matchPackagePattern, packageNameOf } from "../../core/index.ts";
import { isProductionFile } from "../test-files.ts";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, unwrapTypeWrappers } from "./ast.ts";
import { FUNCTION_TYPES, isAstNode, walkAst } from "./branches.ts";
import type { IoSets, ModuleUse } from "./io-modules.ts";
import {
  inTypeContext,
  isBinding,
  isReference,
  moduleIoOf,
  scanIo,
  scopeNames,
} from "./io-modules.ts";
import { fileCandidates } from "./resolve.ts";
import { isRelativeSpecifier } from "./scope.ts";

const RUNTIME_MODULES: ReadonlyArray<string> = ["node:*", "bun:*", "cloudflare:*"];

const UI_PACKAGES: ReadonlyArray<string> = ["react", "react-dom", "@tanstack/*"];

const EFFECT_HTTP_MODULE = /^effect\/(?:unstable\/)?http/;

const EFFECT_RUNTIME_NAME =
  /^(?:Effect|Layer|Context|ManagedRuntime|Config|Logger|Metric|Tracer|Clock|Random|HttpApiBuilder|HttpRouter|HttpClient|HttpServer[A-Za-z]*)$/;

const RUNTIME_GLOBALS: ReadonlySet<string> = new Set([
  "fetch",
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "WebSocket",
  "EventSource",
  "BroadcastChannel",
  "FormData",
  "Headers",
  "Request",
  "Response",
  "FileReader",
  "Blob",
  "File",
  "AbortController",
  "AbortSignal",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "process",
  "Bun",
  "Deno",
  "globalThis",
  "console",
  "performance",
  "caches",
  "crypto",
]);

const WORKER_CLASSES: ReadonlySet<string> = new Set(["DurableObject", "WorkerEntrypoint"]);

const WORKER_HANDLERS: ReadonlySet<string> = new Set(["fetch", "queue", "scheduled", "alarm"]);

const JSX_NODES: ReadonlySet<string> = new Set(["JSXElement", "JSXFragment"]);

type ExportedFunction = {
  readonly name: string;
  readonly node: AstNode;
};

function programBody(program: AstNode): ReadonlyArray<AstNode> {
  const items: unknown = program.body;
  if (!Array.isArray(items)) {
    return [];
  }
  const nodes: ReadonlyArray<unknown> = items;
  return nodes.filter(isAstNode);
}

function declarationOf(statement: AstNode): AstNode | undefined {
  return statement.type === "ExportNamedDeclaration"
    ? (statement.declaration ?? undefined)
    : statement;
}

type TopLevel = {
  readonly functions: ReadonlySet<string>;
  readonly objects: ReadonlyMap<string, AstNode>;
};

function declaredFunctions(declaration: AstNode | undefined): ReadonlyArray<string> {
  if (declaration?.type === "FunctionDeclaration") {
    return declaration.id?.name === undefined ? [] : [declaration.id.name];
  }
  return declaration?.type === "VariableDeclaration"
    ? (declaration.declarations ?? []).flatMap((item) => {
        const init = unwrapTypeWrappers(item?.init);
        return init !== undefined && FUNCTION_TYPES.has(init.type) && item?.id?.name !== undefined
          ? [item.id.name]
          : [];
      })
    : [];
}

function topLevelOf(body: ReadonlyArray<AstNode>): TopLevel {
  const objects = new Map<string, AstNode>();
  for (const statement of body) {
    for (const item of declarationOf(statement)?.declarations ?? []) {
      const init = unwrapTypeWrappers(item?.init);
      if (init?.type === "ObjectExpression" && item?.id?.name !== undefined) {
        objects.set(item.id.name, init);
      }
    }
  }
  return {
    functions: new Set(body.flatMap((statement) => declaredFunctions(declarationOf(statement)))),
    objects,
  };
}

function defaultFunction(value: AstNode | undefined, top: TopLevel): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (FUNCTION_TYPES.has(value.type)) {
    return value.id?.name ?? "default";
  }
  return value.type === "Identifier" && value.name !== undefined && top.functions.has(value.name)
    ? value.name
    : undefined;
}

function functionsExportedBy(statement: AstNode, top: TopLevel): ReadonlyArray<string> {
  if (statement.type === "ExportDefaultDeclaration") {
    const name = defaultFunction(unwrapTypeWrappers(statement.declaration), top);
    return name === undefined ? [] : [name];
  }
  if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") {
    return [];
  }
  const reExport = statement.source !== null && statement.source !== undefined;
  return [
    ...declaredFunctions(statement.declaration ?? undefined),
    ...(statement.specifiers ?? []).flatMap((specifier) => {
      const local = propertyName(specifier?.local);
      return reExport ||
        specifier?.exportKind === "type" ||
        local === undefined ||
        !top.functions.has(local)
        ? []
        : [propertyName(specifier?.exported) ?? local];
    }),
  ];
}

export function exportedFunctions(program: AstNode): ReadonlyArray<ExportedFunction> {
  const body = programBody(program);
  const top = topLevelOf(body);
  return body.flatMap((statement) =>
    functionsExportedBy(statement, top).map((name) => ({ name, node: statement })),
  );
}

function isEffectRuntime(use: ModuleUse): boolean {
  if (packageNameOf(use.specifier) !== "effect") {
    return false;
  }
  const module = use.specifier.split("/")[1];
  return module === undefined
    ? use.names === undefined || use.names.some((name) => EFFECT_RUNTIME_NAME.test(name))
    : EFFECT_RUNTIME_NAME.test(module) || EFFECT_HTTP_MODULE.test(use.specifier);
}

function isShellModule(use: ModuleUse, { sets, platforms }: ShellSearch): boolean {
  return (
    !use.typeOnly &&
    (moduleIoOf(sets, use) !== undefined ||
      isEffectRuntime(use) ||
      platforms.has(packageNameOf(use.specifier)) ||
      RUNTIME_MODULES.some((pattern) => matchModulePattern(pattern, use.specifier)) ||
      UI_PACKAGES.some((pattern) => matchPackagePattern(pattern, use.specifier)))
  );
}

function isWorkerClass(node: AstNode): boolean {
  const parent = node.superClass ?? undefined;
  const name = parent?.type === "MemberExpression" ? memberName(parent) : parent?.name;
  return name !== undefined && WORKER_CLASSES.has(name);
}

function isWorkerHandler(value: AstNode | undefined, top: TopLevel): boolean {
  const object = value?.type === "Identifier" ? top.objects.get(value.name ?? "") : value;
  return (
    object?.type === "ObjectExpression" &&
    (object.properties ?? []).some((property) =>
      WORKER_HANDLERS.has(propertyName(property?.key) ?? ""),
    )
  );
}

function hasShellSyntax(program: AstNode): boolean {
  const names = scopeNames();
  const globals: Array<{ readonly name: string; readonly chain: ReadonlyArray<AstNode> }> = [];
  let found = false;
  walkAst(program, (node, ancestors) => {
    names.declare(node, ancestors);
    found ||=
      JSX_NODES.has(node.type) ||
      (node.type === "YieldExpression" && node.delegate === true) ||
      isWorkerClass(node);
    if (
      node.type === "Identifier" &&
      node.name !== undefined &&
      RUNTIME_GLOBALS.has(node.name) &&
      !isBinding(node, ancestors) &&
      isReference(node, ancestors) &&
      !inTypeContext(ancestors)
    ) {
      globals.push({ name: node.name, chain: [...ancestors] });
    }
  });
  return found || globals.some(({ name, chain }) => !names.shadows(name, chain));
}

function exportsWorkerHandler(program: AstNode): boolean {
  const body = programBody(program);
  const top = topLevelOf(body);
  return body.some(
    (statement) =>
      statement.type === "ExportDefaultDeclaration" &&
      isWorkerHandler(unwrapTypeWrappers(statement.declaration), top),
  );
}

function parseModule(path: string): AstNode | undefined {
  try {
    const program: unknown = parseSync(path, readFileSync(path, "utf8"), {
      preserveParens: false,
    }).program;
    return isAstNode(program) ? program : undefined;
  } catch {
    return undefined;
  }
}

type ShellSearch = {
  readonly file: string;
  readonly sets: IoSets;
  readonly platforms: ReadonlySet<string>;
  readonly inWorkspace: (path: string) => boolean;
};

export function reachesShell(program: AstNode, search: ShellSearch): boolean {
  const seen = new Set([search.file]);
  const pending: Array<{ readonly file: string; readonly program: AstNode }> = [
    { file: search.file, program },
  ];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    const { file, program: module } = current;
    const { modules } = scanIo(module);
    if (
      modules.some((use) => isShellModule(use, search)) ||
      hasShellSyntax(module) ||
      exportsWorkerHandler(module)
    ) {
      return true;
    }
    for (const use of modules) {
      const target =
        use.typeOnly || !isRelativeSpecifier(use.specifier)
          ? undefined
          : fileCandidates(resolve(dirname(file), use.specifier)).find(isProductionFile);
      if (target !== undefined && !seen.has(target) && search.inWorkspace(target)) {
        seen.add(target);
        const next = parseModule(target);
        if (next !== undefined) {
          pending.push({ file: target, program: next });
        }
      }
    }
  }
  return false;
}
