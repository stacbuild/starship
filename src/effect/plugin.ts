import { Array, Option, String } from "effect";
import { noRawCrypto } from "./crypto.ts";
import { noErrorInSuccessChannel } from "./error-channel.ts";
import { noHttpApiBelowShell } from "./http-api-boundary.ts";
import type { EffectNames } from "./http-api-errors.ts";
import {
  collectImports,
  effectNames,
  httpApiErrorReporterIgnore,
  memberOf,
} from "./http-api-errors.ts";
import { oneHttpApiGroup } from "./http-api.ts";
import type { AmbientRead, EffectFixWay } from "./meta.ts";
import { AMBIENT_WAYS, effectMessage, SCHEMA_ERROR_TAG_WAY } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { classMembers, memberAccess, propertyName, TEST_FILE_PATTERN } from "./rule.ts";
import {
  DEFAULT_DETERMINISTIC_KINDS,
  forbidsAmbient,
  isTestOrTestkit,
  SCOPE_OPTION_SCHEMA,
  scopedWorkspace,
  scopeOptions,
  workspaceOf,
} from "./scope.ts";
import { preferInferredService } from "./service.ts";
import { noRawFetch, preferEffectStdlib } from "./stdlib.ts";

export type { AstNode, RuleContext, RuleDefinition, RuleListener, RuleReport } from "./rule.ts";

export type EffectLintPlugin = {
  readonly meta: {
    readonly name: string;
  };
  readonly rules: Readonly<Record<string, RuleDefinition>>;
};

const TAGGED_BASE_CONSTRUCTORS = new Set([
  "TaggedError",
  "TaggedClass",
  "TaggedStruct",
  "TaggedRequest",
]);

const EFFECT_RUN_METHOD = /^run(?:Sync|Promise|Fork|Callback)(?:Exit)?(?:With)?$/;

const EFFECT_TAGGED_COMBINATORS = new Set([
  "fail",
  "succeed",
  "mapError",
  "catch",
  "catchAll",
  "catchTag",
  "catchTags",
  "try",
  "tryPromise",
]);

const BUILTIN_ADT_TAGS = new Set(["Some", "None", "Left", "Right", "Success", "Failure"]);

const RUN_KINDS: ReadonlySet<string> = new Set(["service", "ui", "tooling"]);

const WEB_HANDLER_MODULES: ReadonlySet<string> = new Set([
  "HttpRouter",
  "HttpEffect",
  "HttpApiBuilder",
  "HttpApp",
]);

const WEB_HANDLER_METHOD = /^toWebHandler/;

const HTTP_TRANSPORTS: ReadonlySet<string> = new Set([
  "FetchHttpClient",
  "NodeHttpClient",
  "BunHttpClient",
  "BrowserHttpClient",
]);

const HTTP_TRANSPORT_MODULES: ReadonlySet<string> = new Set([
  "effect/http",
  "effect/unstable/http",
  "@effect/platform",
  "@effect/platform-node",
  "@effect/platform-bun",
  "@effect/platform-browser",
]);

const NODE_CRYPTO_MODULES: ReadonlySet<string> = new Set(["node:crypto", "crypto"]);

const NODE_CRYPTO_RANDOM: ReadonlySet<string> = new Set([
  "randomBytes",
  "randomUUID",
  "randomInt",
  "randomFill",
  "randomFillSync",
  "getRandomValues",
  "generateKey",
  "generateKeySync",
  "generateKeyPair",
  "generateKeyPairSync",
  "generatePrime",
  "generatePrimeSync",
]);

const NODE_CRYPTO_ALIASES: ReadonlyMap<string, string> = new Map([
  ["webcrypto", "crypto"],
  ["subtle", "crypto.subtle"],
]);

const AMBIENT_READS: ReadonlyMap<string, AmbientRead> = new Map<string, AmbientRead>([
  ["Date.now", "time"],
  ["Date.parse", "parse"],
  ["Math.random", "random"],
  ["crypto.randomUUID", "crypto-random"],
  ["crypto.getRandomValues", "crypto-random"],
  ["crypto.subtle.generateKey", "crypto-random"],
  ...Array.map([...NODE_CRYPTO_RANDOM], (name): [string, AmbientRead] => [
    `node:crypto.${name}`,
    "crypto-random",
  ]),
]);

const AMBIENT_VERBS: Readonly<Record<AmbientRead, string>> = {
  time: "read ambient time with",
  random: "read ambient randomness with",
  "crypto-random": "read ambient randomness with",
  parse: "parse dates with",
};

const ORACLE_FILE_PATTERN = /\.oracle\.test\.(?:[cm]?[jt]s|[jt]sx)$/i;

const SCHEMA_CLASS_CONSTRUCTORS: ReadonlySet<string> = new Set(["Class", "TaggedClass"]);

function isTagMemberAccess(node: AstNode | null | undefined): boolean {
  return (
    node !== undefined &&
    node !== null &&
    node.type === "MemberExpression" &&
    node.computed !== true &&
    node.property?.type === "Identifier" &&
    node.property.name === "_tag"
  );
}

type TaggedSuper = "tagged" | "Schema.Error";

function taggedSuper(
  superClass: AstNode | null | undefined,
  schema: EffectNames,
  data: EffectNames,
): TaggedSuper | undefined {
  let current = superClass ?? undefined;
  while (current?.type === "CallExpression") {
    const fromSchema = memberOf(current.callee, schema);
    if (TAGGED_BASE_CONSTRUCTORS.has(fromSchema ?? memberOf(current.callee, data) ?? "")) {
      return "tagged";
    }
    if (fromSchema === "Error") {
      return "Schema.Error";
    }
    current = current.callee ?? undefined;
  }
  return undefined;
}

function fieldTag(superClass: AstNode | null | undefined): AstNode | undefined {
  const fields = Option.getOrUndefined(
    Array.findFirst(superClass?.arguments ?? [], (arg) => arg?.type === "ObjectExpression"),
  );
  return (
    Option.getOrUndefined(
      Array.findFirst(
        fields?.properties ?? [],
        (prop) => prop?.type === "Property" && propertyName(prop.key) === "_tag",
      ),
    ) ?? undefined
  );
}

function memberTag(node: AstNode): AstNode | undefined {
  return Option.getOrUndefined(
    Array.findFirst(
      classMembers(node),
      (member) => member.type === "PropertyDefinition" && propertyName(member.key) === "_tag",
    ),
  );
}

function isConstAssertion(node: AstNode | null | undefined): boolean {
  return (
    node !== undefined &&
    node !== null &&
    node.type === "TSAsExpression" &&
    node.typeAnnotation?.type === "TSTypeReference" &&
    node.typeAnnotation.typeName?.type === "Identifier" &&
    node.typeAnnotation.typeName.name === "const"
  );
}

function isInsideEffectCombinator(node: AstNode): boolean {
  let current = node.parent ?? undefined;
  let depth = 0;
  while (current !== undefined && depth < 6) {
    if (current.type === "CallExpression" && current.callee?.type === "MemberExpression") {
      const obj = current.callee.object?.name;
      const prop = current.callee.property?.name;
      if (obj === "Effect" && prop !== undefined && EFFECT_TAGGED_COMBINATORS.has(prop)) {
        return true;
      }
      if ((obj === "Exit" || obj === "Cause") && prop === "fail") {
        return true;
      }
    }
    current = current.parent ?? undefined;
    depth++;
  }
  return false;
}

function hasTagComparisonInExpr(node: AstNode | null | undefined): boolean {
  if (node === undefined || node === null) {
    return false;
  }
  if (
    node.type === "BinaryExpression" &&
    (node.operator === "===" ||
      node.operator === "!==" ||
      node.operator === "==" ||
      node.operator === "!=")
  ) {
    return isTagMemberAccess(node.left) || isTagMemberAccess(node.right);
  }
  if (node.type === "LogicalExpression") {
    return hasTagComparisonInExpr(node.left) || hasTagComparisonInExpr(node.right);
  }
  return false;
}

const noManualEffectErrorTag: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow manual _tag fields on Error, Schema.Error, or Effect tagged classes; let Schema.TaggedError or Data.TaggedError own the tag.",
    },
    schema: [],
  },
  create(context) {
    const schema = effectNames("Schema", ["Schema"]);
    const data = effectNames("Data", ["Data"]);
    const report = (node: AstNode | undefined, detail: string, way?: EffectFixWay): void => {
      if (node !== undefined) {
        context.report({
          node,
          message: effectMessage(detail, "starship-effect/no-manual-effect-error-tag", way),
        });
      }
    };
    return {
      ImportDeclaration(node) {
        collectImports(node, schema);
        collectImports(node, data);
      },
      ClassDeclaration(node) {
        const { superClass } = node;
        const base = taggedSuper(superClass, schema, data);
        if (base === "tagged") {
          report(
            fieldTag(superClass),
            "Do not declare `_tag` inside Schema.TaggedError or Data.TaggedError fields.",
          );
          report(
            memberTag(node),
            "Do not redeclare `_tag` on a Schema.TaggedError or Data.TaggedError class.",
          );
        } else if (base === "Schema.Error") {
          report(
            fieldTag(superClass) ?? memberTag(node),
            "Do not declare a manual `_tag` on a Schema.Error class.",
            SCHEMA_ERROR_TAG_WAY,
          );
        } else if (superClass?.type === "Identifier" && superClass.name === "Error") {
          report(memberTag(node), "Do not add a manual `_tag` field to `extends Error`.");
        }
      },
    };
  },
};

const noManualTagComparison: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow manual `_tag` equality comparisons; use Effect.catchTag, Effect.catchTags, Match, Schema.is, or Predicate.isTagged.",
    },
    schema: [],
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (
          node.operator !== "===" &&
          node.operator !== "!==" &&
          node.operator !== "==" &&
          node.operator !== "!="
        ) {
          return;
        }
        if (isTagMemberAccess(node.left) || isTagMemberAccess(node.right)) {
          context.report({
            node,
            message: effectMessage(
              "Do not compare `_tag` by hand.",
              "starship-effect/no-manual-tag-comparison",
            ),
          });
        }
      },
    };
  },
};

const noManualTaggedConstruction: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow manually constructing Effect tagged values with `{ _tag: ... }`; use Schema.TaggedError, Data.TaggedClass, Option, or Result constructors.",
    },
    schema: [],
  },
  create(context) {
    return {
      ObjectExpression(node) {
        const properties = node.properties ?? [];
        let tagProp: AstNode | undefined;
        let tagValue: string | undefined;
        for (const prop of properties) {
          if (prop !== null && prop.type === "Property" && propertyName(prop.key) === "_tag") {
            tagProp = prop;
            if (
              typeof prop.value === "object" &&
              prop.value !== null &&
              prop.value.type === "Literal" &&
              typeof prop.value.value === "string"
            ) {
              tagValue = prop.value.value;
            }
            break;
          }
        }
        if (tagProp === undefined) {
          return;
        }
        if (tagValue !== undefined && BUILTIN_ADT_TAGS.has(tagValue)) {
          context.report({
            node,
            message: effectMessage(
              `Do not construct \`{ _tag: "${tagValue}" }\` by hand.`,
              "starship-effect/no-manual-tagged-construction",
            ),
          });
          return;
        }
        if (isConstAssertion(node.parent) || isInsideEffectCombinator(node)) {
          context.report({
            node,
            message: effectMessage(
              "Do not construct Effect tagged values by hand with `{ _tag: ... }`.",
              "starship-effect/no-manual-tagged-construction",
            ),
          });
        }
      },
    };
  },
};

const noServiceConstructorImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow instantiating Context.Service classes with `new`, and importing live service layers into the production files and *.oracle.test.* files of the deterministic kinds starship.config.ts names (default: domain and shared). Other tests and testkits may import live layers.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const scope = scopeOptions(context.options);
    const workspace = scope === undefined ? undefined : workspaceOf(scope, context.filename);
    const localServiceClasses = new Set<string>();
    const deterministic =
      scope !== undefined &&
      workspace !== undefined &&
      (ORACLE_FILE_PATTERN.test(context.filename) || !isTestOrTestkit(context.filename)) &&
      (scope.deterministicKinds ?? DEFAULT_DETERMINISTIC_KINDS).includes(workspace.kind);

    return {
      ClassDeclaration(node) {
        const superClass = node.superClass;
        let current = superClass ?? undefined;
        while (current !== undefined && current.type === "CallExpression") {
          if (
            current.callee?.type === "MemberExpression" &&
            current.callee.object?.type === "Identifier" &&
            current.callee.object.name === "Context" &&
            current.callee.property?.type === "Identifier" &&
            (current.callee.property.name === "Service" || current.callee.property.name === "Tag")
          ) {
            if (node.id?.type === "Identifier" && node.id.name !== undefined) {
              localServiceClasses.add(node.id.name);
            }
            return;
          }
          current = current.callee ?? undefined;
        }
      },
      NewExpression(node) {
        if (node.callee?.type === "Identifier" && node.callee.name !== undefined) {
          if (localServiceClasses.has(node.callee.name)) {
            context.report({
              node,
              message: effectMessage(
                `Do not instantiate Context.Service \`${node.callee.name}\` with \`new\`.`,
                "starship-effect/no-service-constructor-imports",
              ),
            });
          }
        }
      },
      ImportDeclaration(node) {
        if (!deterministic) {
          return;
        }
        const where = `${workspace.name} (${workspace.kind})`;
        const sourceValue =
          node.source?.type === "Literal" && typeof node.source.value === "string"
            ? node.source.value
            : undefined;
        if (sourceValue !== undefined && /\.live(?:\.[cm]?[jt]s)?$/.test(sourceValue)) {
          context.report({
            node,
            message: effectMessage(
              `${where} must not import live service module "${sourceValue}".`,
              "starship-effect/no-service-constructor-imports",
            ),
          });
          return;
        }
        for (const specifier of node.specifiers ?? []) {
          if (
            specifier !== null &&
            specifier.type === "ImportSpecifier" &&
            specifier.imported?.type === "Identifier"
          ) {
            const importedName = specifier.imported.name ?? "";
            if (/Live$/.test(importedName) && importedName.length > 4) {
              context.report({
                node: specifier,
                message: effectMessage(
                  `${where} must not import live service layer \`${importedName}\`.`,
                  "starship-effect/no-service-constructor-imports",
                ),
              });
            }
          }
        }
      },
    };
  },
};

const preferEffectMatch: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Prefer Effect Match (Match.valueTags / Match.typeTags) or Effect.catchTags over switching on `_tag`.",
    },
    schema: [],
  },
  create(context) {
    return {
      SwitchStatement(node) {
        if (isTagMemberAccess(node.discriminant)) {
          context.report({
            node,
            message: effectMessage(
              "Do not switch on `_tag`.",
              "starship-effect/prefer-effect-match",
            ),
          });
        }
      },
      IfStatement(node) {
        if (
          hasTagComparisonInExpr(node.test) &&
          node.alternate !== undefined &&
          node.alternate !== null &&
          node.alternate.type === "IfStatement" &&
          hasTagComparisonInExpr(node.alternate.test)
        ) {
          context.report({
            node,
            message: effectMessage(
              "Do not chain `if / else if` on `_tag`.",
              "starship-effect/prefer-effect-match",
            ),
          });
        }
      },
    };
  },
};

function calledMember(node: AstNode): { readonly obj: string; readonly prop: string } | undefined {
  return memberAccess(node.callee);
}

const noEffectRun: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Effect.run*, ManagedRuntime.make, and web handler builders (HttpRouter.toWebHandler, HttpEffect.toWebHandler*) outside services, ui packages, tooling, the effect pack's hosts, tests, and testkits.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const scoped = scopedWorkspace(context.options, context.filename);
    if (
      scoped === undefined ||
      RUN_KINDS.has(scoped.workspace.kind) ||
      (scoped.scope.hosts ?? []).includes(scoped.workspace.name) ||
      isTestOrTestkit(context.filename)
    ) {
      return {};
    }
    const where = `${scoped.workspace.name} (${scoped.workspace.kind})`;
    return {
      CallExpression(node) {
        const member = calledMember(node);
        if (
          member !== undefined &&
          ((member.obj === "Effect" && EFFECT_RUN_METHOD.test(member.prop)) ||
            (member.obj === "ManagedRuntime" && member.prop === "make") ||
            (WEB_HANDLER_MODULES.has(member.obj) && WEB_HANDLER_METHOD.test(member.prop)))
        ) {
          context.report({
            node,
            message: effectMessage(
              `${where} must not call \`${member.obj}.${member.prop}\`.`,
              "starship-effect/no-effect-run",
            ),
          });
        }
      },
    };
  },
};

function transportModule(source: string): string | undefined {
  if (HTTP_TRANSPORT_MODULES.has(source)) {
    return source;
  }
  const slash = Option.getOrElse(String.lastIndexOf("/")(source), () => -1);
  const name = String.slice(slash + 1)(source);
  return slash !== -1 &&
    HTTP_TRANSPORT_MODULES.has(String.slice(0, slash)(source)) &&
    HTTP_TRANSPORTS.has(name)
    ? name
    : undefined;
}

const noVendorTransport: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow importing concrete HTTP transports (FetchHttpClient, NodeHttpClient, BunHttpClient, BrowserHttpClient) in vendor packages outside tests and testkits; depend on HttpClient.HttpClient and let the composition root provide the transport.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const scoped = scopedWorkspace(context.options, context.filename);
    if (
      scoped === undefined ||
      scoped.workspace.kind !== "vendor" ||
      isTestOrTestkit(context.filename)
    ) {
      return {};
    }
    const where = `${scoped.workspace.name} (${scoped.workspace.kind})`;
    const report = (node: AstNode, transport: string): void => {
      context.report({
        node,
        message: effectMessage(
          `${where} must not import the concrete HTTP transport \`${transport}\`.`,
          "starship-effect/no-vendor-transport",
        ),
      });
    };
    const namespaces = new Set<string>();
    const checkSpecifiers = (node: AstNode, source: string, local: boolean): void => {
      const module = transportModule(source);
      if (module === undefined) {
        return;
      }
      if (HTTP_TRANSPORTS.has(module)) {
        report(node, module);
        return;
      }
      for (const specifier of node.specifiers ?? []) {
        if (
          specifier === null ||
          specifier.importKind === "type" ||
          specifier.exportKind === "type"
        ) {
          continue;
        }
        const name = propertyName(local ? specifier.local : specifier.imported);
        if (
          specifier.type === "ImportNamespaceSpecifier" ||
          specifier.type === "ImportDefaultSpecifier"
        ) {
          if (specifier.local?.name !== undefined) {
            namespaces.add(specifier.local.name);
          }
        } else if (name !== undefined && HTTP_TRANSPORTS.has(name)) {
          report(specifier, name);
        }
      }
    };
    return {
      ImportDeclaration(node) {
        const source = propertyName(node.source);
        if (source !== undefined && node.importKind !== "type") {
          checkSpecifiers(node, source, false);
        }
      },
      ExportNamedDeclaration(node) {
        const source = propertyName(node.source);
        if (source !== undefined && node.exportKind !== "type") {
          checkSpecifiers(node, source, true);
        }
      },
      ImportExpression(node) {
        const source = propertyName(node.source);
        const module = source === undefined ? undefined : transportModule(source);
        if (module !== undefined && HTTP_TRANSPORTS.has(module)) {
          report(node, module);
        }
      },
      MemberExpression(node) {
        const name =
          node.computed === true
            ? propertyName(node.property)
            : node.property?.type === "Identifier"
              ? node.property.name
              : undefined;
        if (
          node.object?.type === "Identifier" &&
          namespaces.has(node.object.name ?? "") &&
          name !== undefined &&
          HTTP_TRANSPORTS.has(name)
        ) {
          report(node, name);
        }
      },
    };
  },
};

function staticProperty(node: AstNode): string | undefined {
  if (node.computed === true) {
    return node.property?.type === "Literal" && typeof node.property.value === "string"
      ? node.property.value
      : undefined;
  }
  return node.property?.type === "Identifier" ? node.property.name : undefined;
}

function memberPath(node: AstNode | null | undefined): ReadonlyArray<string> | undefined {
  if (node?.type === "Identifier") {
    return node.name === undefined ? undefined : [node.name];
  }
  if (node?.type !== "MemberExpression") {
    return undefined;
  }
  const object = memberPath(node.object);
  const property = staticProperty(node);
  return object === undefined || property === undefined ? undefined : [...object, property];
}

function isStringExpression(node: AstNode | null | undefined): boolean {
  if (node === undefined || node === null) {
    return false;
  }
  if (node.type === "TemplateLiteral") {
    return true;
  }
  if (node.type === "Literal") {
    return typeof node.value === "string";
  }
  return (
    node.type === "BinaryExpression" &&
    node.operator === "+" &&
    (isStringExpression(node.left) || isStringExpression(node.right))
  );
}

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "window", "self"]);

const noAmbientTimeOrRandom: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow ambient time and randomness (new Date(), Date.now(), Math.random(), crypto.randomUUID, crypto.getRandomValues, crypto.subtle.generateKey, and the node:crypto random and key generators) and, outside tests, lenient date parsing (Date.parse, new Date(string)) in the deterministic kinds starship.config.ts names (default: domain and shared), every vendor, and every platform package outside the effect pack's hosts; use Effect Clock, DateTime, Random for Math.random, and SecureRandom from effect/crypto for cryptographic randomness. no-raw-crypto covers the rest of node:crypto and crypto.subtle.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const scoped = scopedWorkspace(context.options, context.filename);
    if (scoped === undefined || !forbidsAmbient(scoped.scope, scoped.workspace)) {
      return {};
    }
    const where = `${scoped.workspace.name} (${scoped.workspace.kind})`;
    const test = TEST_FILE_PATTERN.test(context.filename);
    const aliases = new Map<string, string>();
    const report = (node: AstNode, read: AmbientRead, api: string): void => {
      if (read === "parse" && test) {
        return;
      }
      context.report({
        node,
        message: effectMessage(
          `${where} must not ${AMBIENT_VERBS[read]} ${api}.`,
          "starship-effect/no-ambient-time-or-random",
          AMBIENT_WAYS[read],
        ),
      });
    };
    const canonical = (path: ReadonlyArray<string>): string => {
      const [root = "", ...rest] = path;
      const dotted = Array.join(
        GLOBAL_OBJECTS.has(root) ? rest : [aliases.get(root) ?? root, ...rest],
        ".",
      );
      const [module, member, ...tail] = String.split(dotted, ".");
      const alias =
        module === "node:crypto" && member !== undefined
          ? NODE_CRYPTO_ALIASES.get(member)
          : undefined;
      return alias === undefined ? dotted : Array.join([alias, ...tail], ".");
    };
    const checkSpecifiers = (node: AstNode, exported: boolean): void => {
      const source = propertyName(node.source);
      if (source === undefined || !NODE_CRYPTO_MODULES.has(source)) {
        return;
      }
      for (const specifier of node.specifiers ?? []) {
        if (
          specifier === null ||
          specifier.importKind === "type" ||
          specifier.exportKind === "type"
        ) {
          continue;
        }
        const local = specifier.local?.name;
        if (
          specifier.type === "ImportNamespaceSpecifier" ||
          specifier.type === "ImportDefaultSpecifier"
        ) {
          if (local !== undefined) {
            aliases.set(local, "node:crypto");
          }
          continue;
        }
        const name = propertyName(exported ? specifier.local : specifier.imported);
        const alias = name === undefined ? undefined : NODE_CRYPTO_ALIASES.get(name);
        if (name !== undefined && NODE_CRYPTO_RANDOM.has(name)) {
          report(specifier, "crypto-random", `\`${name}\` from "${source}"`);
        } else if (!exported && alias !== undefined && local !== undefined) {
          aliases.set(local, alias);
        }
      }
    };
    return {
      ImportDeclaration(node) {
        if (node.importKind !== "type") {
          checkSpecifiers(node, false);
        }
      },
      ExportNamedDeclaration(node) {
        if (node.exportKind !== "type") {
          checkSpecifiers(node, true);
        }
      },
      MemberExpression(node) {
        const path = memberPath(node);
        const read = path === undefined ? undefined : AMBIENT_READS.get(canonical(path));
        if (path !== undefined && read !== undefined) {
          report(node, read, `\`${Array.join(path, ".")}\``);
        }
      },
      NewExpression(node) {
        const path = memberPath(node.callee);
        if (path === undefined || canonical(path) !== "Date") {
          return;
        }
        const args = node.arguments ?? [];
        if (args.length === 0) {
          report(node, "time", "`new Date()`");
        } else if (args.length === 1 && isStringExpression(args[0])) {
          report(node, "parse", "`new Date(string)`");
        }
      },
    };
  },
};

const noSchemaClass: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Schema.Class and Schema.TaggedClass, however Schema is imported; model data as Schema.Opaque over Schema.Struct or Schema.TaggedStruct. Schema.TaggedError and Schema.Error stay allowed.",
    },
    schema: [],
  },
  create(context) {
    const schema = effectNames("Schema");
    return {
      ImportDeclaration(node) {
        collectImports(node, schema);
      },
      CallExpression(node) {
        const constructor = memberOf(node.callee, schema);
        if (constructor !== undefined && SCHEMA_CLASS_CONSTRUCTORS.has(constructor)) {
          context.report({
            node,
            message: effectMessage(
              `Do not declare a model with \`Schema.${constructor}\`.`,
              "starship-effect/no-schema-class",
            ),
          });
        }
      },
    };
  },
};

export const effectPlugin: EffectLintPlugin = {
  meta: {
    name: "starship-effect",
  },
  rules: {
    "no-manual-effect-error-tag": noManualEffectErrorTag,
    "no-manual-tag-comparison": noManualTagComparison,
    "no-manual-tagged-construction": noManualTaggedConstruction,
    "no-service-constructor-imports": noServiceConstructorImports,
    "prefer-effect-match": preferEffectMatch,
    "no-schema-class": noSchemaClass,
    "no-error-in-success-channel": noErrorInSuccessChannel,
    "no-effect-run": noEffectRun,
    "no-vendor-transport": noVendorTransport,
    "no-ambient-time-or-random": noAmbientTimeOrRandom,
    "prefer-inferred-service": preferInferredService,
    "one-http-api-group": oneHttpApiGroup,
    "http-api-error-reporter-ignore": httpApiErrorReporterIgnore,
    "no-raw-crypto": noRawCrypto,
    "no-raw-fetch": noRawFetch,
    "prefer-effect-stdlib": preferEffectStdlib,
    "no-http-api-below-shell": noHttpApiBelowShell,
  },
};

export default effectPlugin;
