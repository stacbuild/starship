import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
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
import {
  inTypeContext,
  isBinding,
  isReference,
  moduleIoOf,
  scanIo,
  scopeNames,
} from "./io-modules.ts";
import type { ResolvablePackage } from "./resolve.ts";
import { fileCandidates, resolveModuleTargets, subpathImportTargets } from "./resolve.ts";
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

function isEffectRuntime(use: ModuleUse): boolean {
  if (packageNameOf(use.specifier) !== "effect") {
    return false;
  }
  const module = use.specifier.split("/")[1];
  return module === undefined
    ? use.names === undefined || use.names.some((name) => EFFECT_RUNTIME_NAME.test(name))
    : EFFECT_RUNTIME_NAME.test(module) ||
        EFFECT_HTTP_MODULE.test(use.specifier) ||
        matchModulePattern(EFFECT_UI_MODULE, use.specifier);
}

function hasAssetType(node: AstNode): boolean {
  return childNodes(node).some(
    ({ type, key, value }) =>
      type === "ImportAttribute" &&
      propertyName(key) === "type" &&
      isAstNode(value) &&
      ASSET_TYPES.has(stringLiteralValue(value) ?? ""),
  );
}

const isAssetImport = (use: ModuleUse): boolean =>
  !use.typeOnly && (ASSET_SPECIFIER.test(use.specifier) || hasAssetType(use.node));

function isShellModule(use: ModuleUse, { sets, kinds, browserPackages }: ShellSearch): boolean {
  return (
    moduleIoOf(sets, use) !== undefined ||
    isEffectRuntime(use) ||
    kinds.get(packageNameOf(use.specifier)) === "platform" ||
    NODE_BUILTINS.has(use.specifier) ||
    RUNTIME_MODULES.some((pattern) => matchModulePattern(pattern, use.specifier)) ||
    [...UI_PACKAGES, ...BROWSER_ADAPTER_PACKAGES, ...browserPackages].some((pattern) =>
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
    (object.properties ?? []).some((property) =>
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
        (node.id?.properties ?? []).some((property) => propertyName(property?.key) === "env")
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
  return found || globals.some(({ name, chain }) => !names.shadows(name, chain));
}

function exportsWorkerHandler(program: AstNode): boolean {
  const body = programBody(program);
  const top = topLevelValues(body);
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
  readonly root: string;
  readonly sets: IoSets;
  readonly workspace: { readonly name: string };
  readonly kinds: ReadonlyMap<string, StarshipKind>;
  readonly packages: ReadonlyArray<ResolvablePackage>;
  readonly browserPackages: ReadonlyArray<string>;
  readonly inWorkspace: (path: string) => boolean;
};

type Reach = {
  readonly uses: ReadonlyArray<ModuleUse>;
  readonly files: ReadonlyArray<string>;
};

const productionFile = (candidates: ReadonlyArray<string>): ReadonlyArray<string> =>
  candidates.filter(isProductionFile).slice(0, 1);

function reachOf(use: ModuleUse, file: string, search: ShellSearch): Reach {
  const { packages, root, workspace } = search;
  if (use.typeOnly) {
    return { uses: [], files: [] };
  }
  const own = packages.find(({ name }) => name === workspace.name);
  if (use.specifier.startsWith("#")) {
    const targets = own === undefined ? [] : subpathImportTargets(own, use.specifier);
    return {
      uses: targets.flatMap((target) =>
        isRelativeSpecifier(target) ? [] : [{ ...use, specifier: target }],
      ),
      files: targets.flatMap((target) =>
        isRelativeSpecifier(target) && own !== undefined
          ? productionFile(fileCandidates(resolve(root, own.dir, target)))
          : [],
      ),
    };
  }
  return isRelativeSpecifier(use.specifier) || packageNameOf(use.specifier) === workspace.name
    ? {
        uses: [],
        files: resolveModuleTargets(file, use.specifier, packages, root).flatMap(productionFile),
      }
    : { uses: [use], files: [] };
}

export function reachesShell(program: AstNode, search: ShellSearch): boolean {
  const seen = new Set([search.file]);
  const composed = new Set<string>();
  const pending: Array<{ readonly file: string; readonly program: AstNode }> = [
    { file: search.file, program },
  ];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    const { file, program: module } = current;
    const scan = scanIo(module);
    const reaches = scan.modules.map((use) => reachOf(use, file, search));
    const uses = reaches.flatMap((reach) => reach.uses);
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
      scan.modules.some(isAssetImport) ||
      uses.some((use) => isShellModule(use, search)) ||
      hasShellSyntax(module) ||
      exportsWorkerHandler(module)
    ) {
      return true;
    }
    for (const target of reaches.flatMap(({ files }) => files)) {
      if (!seen.has(target) && search.inWorkspace(target)) {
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
