import { Array, Function, Option, String } from "effect";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { parseSync } from "oxc-parser";
import type { StarshipKind } from "../../core/index.ts";
import {
  ISOLATED_KINDS,
  matchModulePattern,
  matchPackagePattern,
  packageNameOf,
} from "../../core/index.ts";
import { isProductionFile } from "../test-files.ts";
import type { AstNode } from "./ast.ts";
import {
  isImportMeta,
  memberName,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "./ast.ts";
import { childNodes, FUNCTION_TYPES, isAstNode, walkAst } from "./branches.ts";
import type { TopLevelValues } from "./exported-functions.ts";
import { programBody, topLevelValues } from "./exported-functions.ts";
import type { IoSets, ModuleUse } from "./io-modules.ts";
import { inTypeContext, isBinding, isReference, scopeNames } from "./bindings.ts";
import { moduleIoOf, NATIVE_PACKAGES, scanIo } from "./io-modules.ts";
import type { ResolvablePackage } from "./resolve.ts";
import { resolveModuleTargets, subpathImportTargets } from "./resolve.ts";
import { isRelativeSpecifier } from "./scope.ts";

const RUNTIME_MODULES: ReadonlyArray<string> = ["node:*", "bun:*", "cloudflare:*"];

const NODE_BUILTINS: ReadonlySet<string> = new Set(builtinModules);

const UI_PACKAGES: ReadonlyArray<string> = [
  "react",
  "react-dom",
  "preact",
  "solid-js",
  "vue",
  "svelte",
  "next",
  "astro",
  "@tanstack/*",
  "react-router",
  "@effect/atom-react",
  "@effect/platform-browser",
  ...NATIVE_PACKAGES,
];

const BROWSER_ADAPTER_PACKAGES: ReadonlyArray<string> = [
  "three",
  "@effect/wa-sqlite",
  "wa-sqlite",
  "sql.js",
  "@sqlite.org/*",
  "idb",
  "hls.js",
  "lowlight",
  "shiki",
  "prismjs",
  "highlight.js",
  "pixi.js",
  "babylonjs",
  "@babylonjs/*",
  "d3",
  "d3-*",
  "chart.js",
  "recharts",
  "echarts",
  "leaflet",
  "mapbox-gl",
  "maplibre-gl",
  "monaco-editor",
  "codemirror",
  "@codemirror/*",
  "prosemirror-*",
  "@tiptap/*",
  "xterm",
  "@xterm/*",
  "pdfjs-dist",
  "lottie-web",
  "konva",
  "fabric",
];

const ASSET_SPECIFIER =
  /(?:\.(?:wasm|css|scss|sass|less|svg|png|jpe?g|webp|avif|gif|woff2?|ttf|otf|mp3|wav|mp4|webm|glb|gltf)(?:\?.*)?|\?(?:worker|sharedworker|url|raw|inline)(?:&.*)?)$/i;

const ASSET_TYPES: ReadonlySet<string> = new Set(["file", "bytes", "css"]);

const EFFECT_UI_MODULE = "effect/ui";

const EFFECT_HTTP_MODULE = /^effect\/(?:unstable\/)?http/;

const EFFECT_RUNTIME_NAME =
  /^(?:Effect|Layer|Context|ManagedRuntime|Config|Logger|Metric|Tracer|Clock|Random|Stream|Queue|PubSub|Deferred|Fiber|Ref|Scope|SynchronizedRef|HttpApiBuilder|HttpRouter|HttpClient|HttpServer[A-Za-z]*)$/;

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
  "WebSocketPair",
  "XMLHttpRequest",
  "HTMLRewriter",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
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
  "self",
  "console",
  "performance",
  "caches",
  "WebAssembly",
  "Worker",
  "SharedWorker",
  "AudioContext",
  "OfflineAudioContext",
  "IntersectionObserver",
  "ResizeObserver",
  "MutationObserver",
  "DOMParser",
  "Image",
  "Audio",
  "MessageChannel",
  "MessagePort",
  "Notification",
  "EventTarget",
  "CustomEvent",
]);

const WORKER_CLASSES: ReadonlySet<string> = new Set(["DurableObject", "WorkerEntrypoint"]);

const WORKER_HANDLERS: ReadonlySet<string> = new Set(["fetch", "queue", "scheduled", "alarm"]);

const JSX_NODES: ReadonlySet<string> = new Set(["JSXElement", "JSXFragment"]);

const DOM_AMBIENT_TYPE =
  /^(?:(?:HTML|SVG|MathML)[A-Za-z0-9]*Element|Element|Node|Document|DocumentFragment|Window|ShadowRoot|DOMRect(?:ReadOnly)?|DOMTokenList|CSSStyleDeclaration|CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D|WebGL(?:2)?RenderingContext|AudioNode|MediaStream(?:Track)?|EventTarget|UIEvent|MouseEvent|PointerEvent|KeyboardEvent|FocusEvent|TouchEvent|DragEvent|WheelEvent|InputEvent|ClipboardEvent|AnimationEvent|TransitionEvent|ResizeObserverEntry|IntersectionObserverEntry|MutationRecord)$/;

const UI_TYPE_NAMESPACES: ReadonlySet<string> = new Set(["JSX", "React"]);

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "TSTypeAliasDeclaration",
  "TSInterfaceDeclaration",
  "TSEnumDeclaration",
  "ClassDeclaration",
]);

function isEffectRuntime(use: ModuleUse): boolean {
  if (packageNameOf(use.specifier) !== "effect") {
    return false;
  }
  const module = String.split(use.specifier, "/")[1];
  return module === undefined
    ? use.names === undefined || Array.some(use.names, (name) => EFFECT_RUNTIME_NAME.test(name))
    : EFFECT_RUNTIME_NAME.test(module) ||
        EFFECT_HTTP_MODULE.test(use.specifier) ||
        matchModulePattern(EFFECT_UI_MODULE, use.specifier);
}

function hasAssetType(node: AstNode): boolean {
  return Array.some(
    childNodes(node),
    ({ type, key, value }) =>
      type === "ImportAttribute" &&
      propertyName(key) === "type" &&
      isAstNode(value) &&
      ASSET_TYPES.has(stringLiteralValue(value) ?? ""),
  );
}

const isAssetImport = (use: ModuleUse): boolean =>
  !use.typeOnly && (ASSET_SPECIFIER.test(use.specifier) || hasAssetType(use.node));

function isShellModule(
  use: ModuleUse,
  { sets, kinds, uiLibraries, browserPackages }: ShellSearch,
): boolean {
  const name = packageNameOf(use.specifier);
  return (
    moduleIoOf(sets, use) !== undefined ||
    isEffectRuntime(use) ||
    kinds.get(name) === "platform" ||
    uiLibraries.has(name) ||
    NODE_BUILTINS.has(use.specifier) ||
    Array.some(RUNTIME_MODULES, (pattern) => matchModulePattern(pattern, use.specifier)) ||
    Array.some([...UI_PACKAGES, ...BROWSER_ADAPTER_PACKAGES, ...browserPackages], (pattern) =>
      matchPackagePattern(pattern, use.specifier),
    )
  );
}

function isWorkerClass(node: AstNode): boolean {
  const parent = node.superClass ?? undefined;
  const name = parent?.type === "MemberExpression" ? memberName(parent) : parent?.name;
  return name !== undefined && WORKER_CLASSES.has(name);
}

function isWorkerHandler(value: AstNode | undefined, top: TopLevelValues): boolean {
  const object = value?.type === "Identifier" ? top.get(value.name ?? "") : value;
  return (
    object?.type === "ObjectExpression" &&
    Array.some(object.properties ?? [], (property) =>
      WORKER_HANDLERS.has(propertyName(property?.key) ?? ""),
    )
  );
}

function readsImportMetaEnv(node: AstNode): boolean {
  switch (node.type) {
    case "MemberExpression":
      return memberName(node) === "env" && isImportMeta(unwrapTypeWrappers(node.object));
    case "VariableDeclarator":
      return (
        isImportMeta(unwrapTypeWrappers(node.init)) &&
        Array.some(node.id?.properties ?? [], (property) => propertyName(property?.key) === "env")
      );
    default:
      return false;
  }
}

const isAsync = (node: AstNode): boolean =>
  node.type === "AwaitExpression" ||
  (FUNCTION_TYPES.has(node.type) && node.async === true) ||
  (node.type === "ForOfStatement" && node.await === true);

function hasShellSyntax(program: AstNode): boolean {
  const names = scopeNames();
  const globals: Array<{ readonly name: string; readonly chain: ReadonlyArray<AstNode> }> = [];
  let found = false;
  walkAst(program, (node, ancestors) => {
    names.declare(node, ancestors);
    found ||=
      JSX_NODES.has(node.type) ||
      (node.type === "YieldExpression" && node.delegate === true) ||
      isAsync(node) ||
      readsImportMetaEnv(node) ||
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
  return found || Array.some(globals, ({ name, chain }) => !names.shadows(name, chain));
}

function rootTypeName(
  node: AstNode | null | undefined,
): { readonly name: string; readonly qualified: boolean } | undefined {
  if (node === undefined || node === null) {
    return undefined;
  }
  if (node.type === "Identifier" && node.name !== undefined) {
    return { name: node.name, qualified: false };
  }
  let current: AstNode | null | undefined = node;
  while (current?.type === "TSQualifiedName") {
    current = current.left;
  }
  return current?.type === "Identifier" && current.name !== undefined
    ? { name: current.name, qualified: true }
    : undefined;
}

function hasDomUiTypes(program: AstNode): boolean {
  const uiTypes = new Set<string>();
  const localTypes = new Set<string>();
  const refs: Array<{ readonly name: string; readonly qualified: boolean }> = [];
  walkAst(program, (node, ancestors) => {
    if (node.type === "ImportDeclaration") {
      const specifier = stringLiteralValue(node.source);
      const ui =
        specifier !== undefined &&
        Array.some(UI_PACKAGES, (pattern) => matchPackagePattern(pattern, specifier));
      for (const item of node.specifiers ?? []) {
        const name = item?.local?.name;
        if (name !== undefined) {
          (ui ? uiTypes : localTypes).add(name);
        }
      }
    } else if (TYPE_DECLARATIONS.has(node.type) && node.id?.name !== undefined) {
      localTypes.add(node.id.name);
    } else if (
      node.type === "Identifier" &&
      node.name !== undefined &&
      ancestors.at(-1)?.type === "TSTypeParameter"
    ) {
      localTypes.add(node.name);
    } else if (node.type === "TSTypeReference") {
      const root = rootTypeName(node.typeName);
      if (root !== undefined) {
        refs.push(root);
      }
    }
  });
  return Array.some(
    refs,
    ({ name, qualified }) =>
      uiTypes.has(name) ||
      (!localTypes.has(name) &&
        (qualified ? UI_TYPE_NAMESPACES.has(name) : DOM_AMBIENT_TYPE.test(name))),
  );
}

function exportsWorkerHandler(program: AstNode): boolean {
  const body = programBody(program);
  const top = topLevelValues(body);
  return Array.some(
    body,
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
  readonly root: string;
  readonly sets: IoSets;
  readonly workspace: { readonly name: string; readonly kind: StarshipKind };
  readonly kinds: ReadonlyMap<string, StarshipKind>;
  readonly uiLibraries: ReadonlySet<string>;
  readonly packages: ReadonlyArray<ResolvablePackage>;
  readonly browserPackages: ReadonlyArray<string>;
  readonly ownerOf: (path: string) => string | undefined;
};

type Reach = {
  readonly uses: ReadonlyArray<ModuleUse>;
  readonly files: ReadonlyArray<string>;
};

const productionFile = (candidates: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(candidates, isProductionFile).slice(0, 1);

function namedModules(
  specifier: string,
  { packages, workspace }: ShellSearch,
): ReadonlyArray<string> {
  if (!String.startsWith("#")(specifier)) {
    return [specifier];
  }
  const own = Option.getOrUndefined(
    Array.findFirst(packages, ({ name }) => name === workspace.name),
  );
  return own === undefined
    ? []
    : Array.filter(subpathImportTargets(own, specifier), (target) => !isRelativeSpecifier(target));
}

function reachOf(use: ModuleUse, file: string, search: ShellSearch): Reach {
  const { packages, root, workspace, ownerOf } = search;
  const { specifier, typeOnly } = use;
  if (typeOnly) {
    return { uses: [], files: [] };
  }
  const files = Array.flatMap(
    resolveModuleTargets(file, specifier, packages, root),
    productionFile,
  );
  const name = packageNameOf(specifier);
  if (isRelativeSpecifier(specifier) || name === workspace.name) {
    return { uses: [], files };
  }
  const aliased = Array.filter(
    Array.flatMap(files, (target) => {
      const owner = ownerOf(target);
      return owner === undefined ? [] : [owner];
    }),
    (owner) => owner !== name && owner !== workspace.name,
  );
  return {
    uses: Array.map([...namedModules(specifier, search), ...aliased], (module) => ({
      ...use,
      specifier: module,
    })),
    files,
  };
}

export const reachesShell: {
  (search: ShellSearch): (program: AstNode) => boolean;
  (program: AstNode, search: ShellSearch): boolean;
} = Function.dual(2, (program: AstNode, search: ShellSearch): boolean => {
  const seen = new Set([search.file]);
  const composed = new Set<string>();
  const pending: Array<{ readonly file: string; readonly program: AstNode }> = [
    { file: search.file, program },
  ];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    const { file, program: module } = current;
    const scan = scanIo(module);
    const reaches = Array.map(scan.modules, (use) => reachOf(use, file, search));
    const uses = Array.flatMap(reaches, (reach) => reach.uses);
    for (const { specifier } of uses) {
      const name = packageNameOf(specifier);
      const kind = search.kinds.get(name);
      if (kind !== undefined && ISOLATED_KINDS.includes(kind)) {
        composed.add(name);
      }
    }
    if (
      composed.size > 1 ||
      scan.globals.length > 0 ||
      Array.some(scan.modules, isAssetImport) ||
      Array.some(uses, (use) => isShellModule(use, search)) ||
      hasShellSyntax(module) ||
      (search.workspace.kind === "ui" && hasDomUiTypes(module)) ||
      exportsWorkerHandler(module)
    ) {
      return true;
    }
    for (const target of Array.flatMap(reaches, ({ files }) => files)) {
      if (!seen.has(target) && search.ownerOf(target) === search.workspace.name) {
        seen.add(target);
        const next = parseModule(target);
        if (next !== undefined) {
          pending.push({ file: target, program: next });
        }
      }
    }
  }
  return false;
});
