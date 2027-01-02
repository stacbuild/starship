import { resolve } from "node:path";
import { formatOxlintMessage, matchGlob, matchGlobWithin } from "../../core/index.ts";
import { Array, Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import {
  isImportMeta,
  memberName,
  propertyName,
  stringLiteralValue,
  unwrapTypeWrappers,
} from "./ast.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  owningWorkspace,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
  SELECTORS_SCHEMA,
  Selectors,
  selects,
} from "./scope.ts";

const AMBIENT_ENV_GLOBALS: ReadonlySet<string> = new Set(["process", "Bun", "Deno"]);

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "global", "self", "window"]);

type EnvModule = {
  readonly source: string;
  readonly imports: ReadonlySet<string>;
};

const BUILTIN_ENV_MODULES: ReadonlyArray<EnvModule> = [
  { source: "node:process", imports: new Set(["env"]) },
  { source: "process", imports: new Set(["env"]) },
  { source: "bun", imports: new Set(["env"]) },
  { source: "cloudflare:workers", imports: new Set(["env"]) },
];

const EnvModuleOption = Schema.Struct({
  source: Schema.String,
  imports: Schema.Array(Schema.String),
});

const AmbientEnvOptions = Schema.Struct({
  ...ScopeFields,
  allow: Schema.optionalKey(Selectors),
  allowPaths: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  allowTests: Schema.optionalKey(Schema.Boolean),
  envModules: EnvModuleOption.pipe(Schema.Array, Schema.optionalKey),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(AmbientEnvOptions));

function envModulesOf(
  declared: ReadonlyArray<typeof EnvModuleOption.Type>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const modules = new Map<string, ReadonlySet<string>>();
  for (const module of [
    ...BUILTIN_ENV_MODULES,
    ...Array.map(declared, (entry) => ({ source: entry.source, imports: new Set(entry.imports) })),
  ]) {
    modules.set(module.source, new Set([...(modules.get(module.source) ?? []), ...module.imports]));
  }
  return modules;
}

function ambientEnvHolder(node: AstNode | null | undefined): string | undefined {
  const target = unwrapTypeWrappers(node);
  if (target === undefined) {
    return undefined;
  }
  if (isImportMeta(target)) {
    return "import.meta";
  }
  if (target.type === "Identifier" && target.name !== undefined) {
    return AMBIENT_ENV_GLOBALS.has(target.name) ? target.name : undefined;
  }
  if (target.type !== "MemberExpression") {
    return undefined;
  }
  const outer = unwrapTypeWrappers(target.object);
  const inner = memberName(target);
  return outer?.type === "Identifier" &&
    GLOBAL_OBJECTS.has(outer.name ?? "") &&
    inner !== undefined &&
    AMBIENT_ENV_GLOBALS.has(inner)
    ? `${outer.name ?? ""}.${inner}`
    : undefined;
}

export const noAmbientEnv: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow ambient environment reads (process.env, Bun.env, Deno.env, import.meta.env, env from cloudflare:workers, and host-declared env modules) outside the workspaces the ambientEnv pack allows, the repo-relative paths in allowPaths, and tests when allowTests is set.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          allow: SELECTORS_SCHEMA,
          allowPaths: { type: "array", items: { type: "string" } },
          allowTests: { type: "boolean" },
          envModules: { type: "array", items: { type: "object" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel = options === undefined ? undefined : repoRelative(options.root, file);
    const current =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (
      options === undefined ||
      rel === undefined ||
      current === undefined ||
      (options.allowTests === true && isTestSupportFile(file)) ||
      Array.some(options.allow ?? [], (selector) => selects(selector, current)) ||
      Array.some(
        options.allowPaths ?? [],
        (pattern) => matchGlob(pattern, rel) || matchGlobWithin(pattern, rel),
      )
    ) {
      return {};
    }
    const envModules = envModulesOf(options.envModules ?? []);
    const report = (node: AstNode, read: string): void => {
      context.report({
        node,
        message: formatOxlintMessage(
          `${describeWorkspace(current)} must not read ambient environment (\`${read}\`).`,
          LINT_RULE_META["starship/no-ambient-env"],
        ),
      });
    };
    const moduleLocals = new Map<string, EnvModule>();
    const reportExports = (node: AstNode, source: string): void => {
      const imports = envModules.get(source);
      if (imports === undefined || node.exportKind === "type") {
        return;
      }
      if (node.type === "ExportAllDeclaration") {
        report(node, `export * from "${source}"`);
        return;
      }
      for (const specifier of node.specifiers ?? []) {
        const name = propertyName(specifier?.local);
        if (specifier !== null && name !== undefined && imports.has(name)) {
          report(specifier, `${name} from "${source}"`);
        }
      }
    };
    return {
      ImportDeclaration(node) {
        const source = stringLiteralValue(node.source);
        const imports = source === undefined ? undefined : envModules.get(source);
        if (source === undefined || imports === undefined || node.importKind === "type") {
          return;
        }
        for (const specifier of node.specifiers ?? []) {
          if (specifier === null || specifier.importKind === "type") {
            continue;
          }
          const local = specifier.local?.name;
          if (specifier.type === "ImportSpecifier") {
            const name = propertyName(specifier.imported);
            if (name !== undefined && imports.has(name)) {
              report(specifier, `${name} from "${source}"`);
            }
          } else if (local !== undefined) {
            moduleLocals.set(local, { source, imports });
          }
        }
      },
      ExportNamedDeclaration(node) {
        const source = stringLiteralValue(node.source);
        if (source !== undefined) {
          reportExports(node, source);
        }
      },
      ExportAllDeclaration(node) {
        const source = stringLiteralValue(node.source);
        if (source !== undefined) {
          reportExports(node, source);
        }
      },
      MemberExpression(node) {
        const name = memberName(node);
        if (name === undefined) {
          return;
        }
        const holder = name === "env" ? ambientEnvHolder(node.object) : undefined;
        if (holder !== undefined) {
          report(node, `${holder}.env`);
          return;
        }
        const object = unwrapTypeWrappers(node.object);
        const module =
          object?.type === "Identifier" ? moduleLocals.get(object.name ?? "") : undefined;
        if (module !== undefined && module.imports.has(name)) {
          report(node, `${name} from "${module.source}"`);
        }
      },
      VariableDeclarator(node) {
        if (node.id?.type !== "ObjectPattern") {
          return;
        }
        const init = unwrapTypeWrappers(node.init);
        const holder = ambientEnvHolder(init);
        const module = init?.type === "Identifier" ? moduleLocals.get(init.name ?? "") : undefined;
        for (const property of node.id.properties ?? []) {
          const name = property?.type === "Property" ? propertyName(property.key) : undefined;
          if (property === null || name === undefined) {
            continue;
          }
          if (holder !== undefined && name === "env") {
            report(property, `${holder}.env`);
          } else if (module !== undefined && module.imports.has(name)) {
            report(property, `${name} from "${module.source}"`);
          }
        }
      },
    };
  },
};
