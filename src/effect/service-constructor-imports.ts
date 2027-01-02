import { String } from "effect";
import { effectMessage } from "./meta.ts";
import type { RuleDefinition } from "./rule.ts";
import {
  DEFAULT_DETERMINISTIC_KINDS,
  describeWorkspace,
  isTestOrTestkit,
  isWiringFile,
  SCOPE_OPTION_SCHEMA,
  scopedWorkspace,
} from "./scope.ts";

const ORACLE_FILE_PATTERN = /\.oracle\.test\.(?:[cm]?[jt]s|[jt]sx)$/i;

const WIRING_KINDS: ReadonlySet<string> = new Set(["domain", "vendor"]);

const OWN_LAYER_SOURCE = /^\.\/(?:(?:repo|http)\/|live)/;

function isOwnLayerSource(source: string): boolean {
  return OWN_LAYER_SOURCE.test(source) && !String.includes("/../")(source);
}

export const noServiceConstructorImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow instantiating Context.Service classes with `new`, and importing live service layers into the production files and *.oracle.test.* files of the deterministic kinds starship.config.ts names (default: domain and shared). Other tests and testkits may import live layers, and so may the wiring files src/index.* and src/live.* of a domain or vendor package, from ./repo/*, ./http/*, and ./live*.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedWorkspace(context.options, context.filename);
    const localServiceClasses = new Set<string>();
    const deterministic =
      file !== undefined &&
      (ORACLE_FILE_PATTERN.test(context.filename) || !isTestOrTestkit(context.filename)) &&
      (file.scope.deterministicKinds ?? DEFAULT_DETERMINISTIC_KINDS).includes(file.workspace.kind);
    const wiring =
      file !== undefined &&
      WIRING_KINDS.has(file.workspace.kind) &&
      isWiringFile(file, context.filename);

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
        const where = describeWorkspace(file);
        const sourceValue =
          node.source?.type === "Literal" && typeof node.source.value === "string"
            ? node.source.value
            : undefined;
        if (wiring && sourceValue !== undefined && isOwnLayerSource(sourceValue)) {
          return;
        }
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
