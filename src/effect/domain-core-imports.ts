import { isBuiltin } from "node:module";
import { Array, Function, Option, String } from "effect";
import type { Binding, BindingScope } from "./bindings.ts";
import { lookup, memberName, walkScopes } from "./bindings.ts";
import { globalReads } from "./crypto.ts";
import { DOMAIN_IMPORT_WAYS } from "./domain-meta.ts";
import type { EffectFixWay } from "./meta.ts";
import { effectMessage } from "./meta.ts";
import { nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { propertyName } from "./rule.ts";
import type { ScopedFile, SyntaxNode } from "./scope.ts";
import {
  describePureCore,
  mayDeclareHttpApi,
  pureImportsFile,
  SCOPE_OPTION_SCHEMA,
  unwrapExpression,
} from "./scope.ts";

const ALGEBRA: ReadonlySet<string> = new Set([
  "Array",
  "BigDecimal",
  "BigInt",
  "Boolean",
  "Brand",
  "Cause",
  "Chunk",
  "Clock",
  "Context",
  "Data",
  "DateTime",
  "Duration",
  "Effect",
  "Either",
  "Equal",
  "Equivalence",
  "Exit",
  "Formatter",
  "Function",
  "Hash",
  "HashMap",
  "HashSet",
  "Iterable",
  "JSONSchema",
  "JsonSchema",
  "Layer",
  "Match",
  "NonEmptyArray",
  "Number",
  "Option",
  "Order",
  "Ordering",
  "ParseResult",
  "Pipe",
  "Pipeable",
  "Predicate",
  "Random",
  "Record",
  "Redacted",
  "RegExp",
  "Result",
  "Schema",
  "SchemaAST",
  "SchemaGetter",
  "SchemaIssue",
  "SchemaTransformation",
  "ServiceMap",
  "String",
  "Struct",
  "Symbol",
  "Tuple",
  "Types",
  "UnknownException",
  "absurd",
  "dual",
  "flow",
  "identity",
  "pipe",
]);

const EFFECT_BARRELS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["effect", ALGEBRA],
  ["effect/crypto", new Set(["SecureRandom"])],
  ["effect/encoding", new Set(["Base64Url", "Hex"])],
]);

const PARSER_BARRELS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ...EFFECT_BARRELS,
  ["effect/encoding", new Set(["Base64", "Base64Url", "Hex"])],
]);

const HTTP_CONTRACT: ReadonlySet<string> = new Set([
  "HttpApi",
  "HttpApiEndpoint",
  "HttpApiError",
  "HttpApiGroup",
  "HttpApiMiddleware",
  "HttpApiSchema",
  "HttpApiSecurity",
]);

const HTTP_CONTRACT_BARRELS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ...EFFECT_BARRELS,
  ["effect/http-api", HTTP_CONTRACT],
  ["effect/unstable/httpapi", HTTP_CONTRACT],
]);

const BLOCKED_MEMBERS: ReadonlyMap<string, RegExp> = new Map([
  [
    "Effect",
    /^(?:sleep|delay|(?:retry|repeat|timeout|cached|fork)(?:[A-Z]\w*)?|schedule(?:From)?|makeSemaphore|makeLatch|acquireRelease\w*)$/,
  ],
  ["Clock", /^sleep$/],
  ["Layer", /^(?:scoped|scopedDiscard|unwrapScoped|effectDiscard)$/],
  ["SecureRandom", /Unsafe$/],
]);

const PROMISE_BRIDGE = /^(?:tryPromise|promise|(?:callback|async)(?:[A-Z]\w*)?)$/;

const BLOCKED_GLOBALS: ReadonlyArray<readonly [target: string, way: EffectFixWay]> = [
  ["crypto.subtle", DOMAIN_IMPORT_WAYS.move],
  ["process.env", DOMAIN_IMPORT_WAYS.argument],
  ["process.argv", DOMAIN_IMPORT_WAYS.argument],
];

const RUN_TIME_SOURCE = "a module named at run time";

const RUNTIME_SOURCE = /^(?:(?:node|bun|cloudflare):|bun$|effect(?:\/|$)|@effect\/)/;

const LOCAL_SOURCE = /^(?:\.{1,2}(?:\/|$)|#)/;

type LoadedName = {
  readonly node: AstNode;
  readonly name: string | undefined;
};

type ModuleUse = {
  readonly node: AstNode;
  readonly source: string;
  readonly names: ReadonlyArray<LoadedName> | undefined;
};

type Problem = {
  readonly node: AstNode;
  readonly detail: string;
  readonly way?: EffectFixWay;
};

function effectModule(
  source: string,
): { readonly barrel: string; readonly name: string } | undefined {
  const [root, ...rest] = String.split(source, "/");
  const name = rest.at(-1);
  return root !== "effect" || name === undefined
    ? undefined
    : { barrel: Array.join([root, ...rest.slice(0, -1)], "/"), name };
}

type Barrels = ReadonlyMap<string, ReadonlySet<string>>;

const isAllowedModule: {
  (barrels: Barrels): (source: string) => boolean;
  (source: string, barrels: Barrels): boolean;
} = Function.dual(2, (source: string, barrels: Barrels): boolean => {
  const module = effectModule(source);
  return module !== undefined && barrels.get(module.barrel)?.has(module.name) === true;
});

function blockedMembers(
  module: string,
  members: ReadonlyArray<LoadedName>,
): ReadonlyArray<Problem> {
  return Array.flatMap(members, ({ node, name = "" }): ReadonlyArray<Problem> => {
    const detail = `must not use \`${module}.${name}\``;
    if (module === "Effect" && PROMISE_BRIDGE.test(name)) {
      return [{ node, detail, way: DOMAIN_IMPORT_WAYS.bridge }];
    }
    return BLOCKED_MEMBERS.get(module)?.test(name) === true ? [{ node, detail }] : [];
  });
}

function isOwnSource(source: string, { scope }: ScopedFile): boolean {
  return (
    LOCAL_SOURCE.test(source) ||
    Array.some(
      scope.workspaces,
      ({ name }) => source === name || String.startsWith(`${name}/`)(source),
    )
  );
}

function barrelProblems(
  { node, source, names }: ModuleUse,
  allowed: ReadonlySet<string>,
): ReadonlyArray<Problem> {
  if (names === undefined) {
    return [
      {
        node,
        detail: `must not load every module of "${source}"`,
        way: DOMAIN_IMPORT_WAYS.named,
      },
    ];
  }
  return Array.flatMap(names, ({ node: specifier, name }) =>
    name === undefined
      ? barrelProblems({ node: specifier, source, names: undefined }, allowed)
      : allowed.has(name)
        ? []
        : [{ node: specifier, detail: `must not import \`${name}\` from "${source}"` }],
  );
}

const isParserLibrary = ({ workspace }: ScopedFile, source: string): boolean =>
  workspace.kind === "vendor" &&
  source !== RUN_TIME_SOURCE &&
  !RUNTIME_SOURCE.test(source) &&
  !isBuiltin(source);

function barrelsOf(file: ScopedFile): Barrels {
  return file.workspace.kind === "vendor"
    ? PARSER_BARRELS
    : mayDeclareHttpApi(file)
      ? HTTP_CONTRACT_BARRELS
      : EFFECT_BARRELS;
}

function moduleProblems(use: ModuleUse, file: ScopedFile): ReadonlyArray<Problem> {
  const { node, source, names } = use;
  if (isOwnSource(source, file) || isParserLibrary(file, source)) {
    return [];
  }
  const barrels = barrelsOf(file);
  const allowed = barrels.get(source);
  if (allowed !== undefined) {
    return barrelProblems(use, allowed);
  }
  if (!isAllowedModule(source, barrels)) {
    return [{ node, detail: `must not import "${source}"` }];
  }
  return blockedMembers(effectModule(source)?.name ?? "", names ?? []);
}

function specifierNames(node: AstNode): ReadonlyArray<LoadedName> {
  return Array.flatMap(node.specifiers ?? [], (specifier) =>
    specifier === null
      ? []
      : [
          {
            node: specifier,
            name:
              specifier.type === "ImportSpecifier"
                ? propertyName(specifier.imported)
                : specifier.type === "ExportSpecifier"
                  ? propertyName(specifier.local)
                  : undefined,
          },
        ],
  );
}

function importTypeNames(node: AstNode): ReadonlyArray<LoadedName> | undefined {
  let qualifier = nodeAt(node, "qualifier");
  while (qualifier?.type === "TSQualifiedName") {
    qualifier = qualifier.left ?? undefined;
  }
  return qualifier === undefined ? undefined : [{ node, name: propertyName(qualifier) }];
}

function literalText(node: AstNode | null | undefined): string | undefined {
  if (node?.type === "TemplateLiteral") {
    const [quasi, ...others] = nodesAt(node, "quasis");
    const text = quasi?.value;
    return others.length === 0 && typeof text === "object" && text !== null && "cooked" in text
      ? globalThis.String(text.cooked)
      : undefined;
  }
  return node?.type === "Literal" ? propertyName(node) : undefined;
}

function moduleUse(node: SyntaxNode): ModuleUse | undefined {
  const use = (
    source: string | undefined,
    names: ReadonlyArray<LoadedName> | undefined,
  ): ModuleUse | undefined => (source === undefined ? undefined : { node, source, names });
  switch (node.type) {
    case "ImportDeclaration":
    case "ExportNamedDeclaration":
      return use(propertyName(node.source), specifierNames(node));
    case "ExportAllDeclaration":
      return use(propertyName(node.source), undefined);
    case "TSImportType":
      return use(propertyName(node.source), importTypeNames(node));
    case "TSImportEqualsDeclaration":
      return use(propertyName(node.moduleReference?.expression), undefined);
    case "ImportExpression":
      return use(literalText(node.source) ?? RUN_TIME_SOURCE, undefined);
    default:
      return node.callee?.type === "Identifier" && node.callee.name === "require"
        ? use(literalText(node.arguments?.[0]) ?? RUN_TIME_SOURCE, undefined)
        : undefined;
  }
}

function importedModule({ node, name }: Binding): string | undefined {
  const source = propertyName(node.source) ?? "";
  const specifier = Option.getOrUndefined(
    Array.findFirst(node.specifiers ?? [], (candidate) => candidate?.local?.name === name),
  );
  return specifier?.type === "ImportNamespaceSpecifier"
    ? isAllowedModule(source, EFFECT_BARRELS)
      ? effectModule(source)?.name
      : undefined
    : EFFECT_BARRELS.has(source)
      ? propertyName(specifier?.imported)
      : undefined;
}

function memberProblems(node: AstNode, scope: BindingScope): ReadonlyArray<Problem> {
  const object = unwrapExpression(node.type === "VariableDeclarator" ? node.init : node.object);
  const binding = object?.type === "Identifier" ? lookup(scope, object.name ?? "") : undefined;
  const module = binding?.kind === "import" ? importedModule(binding) : undefined;
  if (module === undefined) {
    return [];
  }
  const members: ReadonlyArray<LoadedName> =
    node.type === "MemberExpression"
      ? [{ node, name: memberName(node) }]
      : Array.flatMap(node.id?.properties ?? [], (property) =>
          property === null ? [] : [{ node: property, name: propertyName(property.key) }],
        );
  return blockedMembers(module, members);
}

function runtimeProblems(program: AstNode): ReadonlyArray<Problem> {
  const problems: Array<Problem> = [];
  walkScopes(program, (node, scope) => {
    if (node.type === "MemberExpression" || node.type === "VariableDeclarator") {
      problems.push(...memberProblems(node, scope));
    }
  });
  const globals = Array.flatMap(BLOCKED_GLOBALS, ([target, way]) =>
    Array.map(globalReads(program, target), ({ node, text }): Problem => ({
      node,
      detail: `must not read \`${text}\``,
      way,
    })),
  );
  const promises = Array.map(globalReads(program, "Promise"), ({ node, text }): Problem => ({
    node,
    detail: `must not create or combine a raw \`${text}\``,
    way: DOMAIN_IMPORT_WAYS.bridge,
  }));
  return [...problems, ...globals, ...promises];
}

export const domainCoreImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow only pure code in the domain core (production files of a domain package outside src/repo/**, src/http/**, and src/live.*, src/index.* included) and in every production file of a shared package. Value and type imports may name relative files, `#` subpaths, workspace packages, the pure modules of effect, SecureRandom from effect/crypto, and Base64Url and Hex from effect/encoding. A shared package that no-http-api-below-shell lets declare the HTTP contract may also name HttpApi, HttpApiGroup, HttpApiEndpoint, HttpApiError, HttpApiSchema, HttpApiMiddleware, and HttpApiSecurity from effect/http-api or effect/unstable/httpapi. Under src/parsers/** of a vendor package that declares vendor: { parsers: true }, third-party packages such as cheerio and Base64 from effect/encoding pass too. Every other package, Node builtin, and Effect module fails, and so do Effect.sleep, delay, timeout*, retry, repeat, schedule, cached*, fork*, makeSemaphore, makeLatch, and acquireRelease, Effect.promise, tryPromise, callback*, and async*, the global Promise, Clock.sleep, scoped Layers, SecureRandom's *Unsafe functions, crypto.subtle, process.env, and process.argv.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = pureImportsFile(context.options, context.filename);
    if (file === undefined) {
      return {};
    }
    const report = (problems: ReadonlyArray<Problem>): void => {
      for (const { node, detail, way } of problems) {
        context.report({
          node,
          message: effectMessage(
            `${describePureCore(file)} ${detail}.`,
            "starship-effect/domain-core-imports",
            way,
          ),
        });
      }
    };
    const check = (node: AstNode): void => {
      const use = moduleUse(node);
      if (use !== undefined) {
        report(moduleProblems(use, file));
      }
    };
    return {
      Program(program) {
        report(runtimeProblems(program));
      },
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      TSImportEqualsDeclaration: check,
      TSImportType: check,
      ImportExpression: check,
      CallExpression: check,
    };
  },
};
