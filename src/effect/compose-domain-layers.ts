import { Array } from "effect";
import { effectMessage } from "./meta.ts";
import { nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { propertyName } from "./rule.ts";
import {
  describeWorkspace,
  productionPath,
  SCOPE_OPTION_SCHEMA,
  scopedWorkspace,
  unwrapExpression,
} from "./scope.ts";

const MAX_RAW_LAYERS = 2;

const INDEX_PATH = /^src\/index\.[^/]+$/;

const REPOSITORY_SOURCE = /^\.\/repo\//;

const LIVE_NAME = /Live$/;

type LayerSource = { readonly file: string; readonly name: string };

type RawLayer = { readonly node: AstNode; readonly name: string };

const isLive = (name: string | undefined): boolean => name !== undefined && LIVE_NAME.test(name);

function rawLayers(program: AstNode): ReadonlyArray<RawLayer> {
  const statements = nodesAt(program, "body");
  const repositories = new Map<string, LayerSource>();
  const constants = new Map<string, AstNode>();
  for (const statement of statements) {
    const source = propertyName(statement.source) ?? "";
    for (const specifier of statement.type === "ImportDeclaration"
      ? (statement.specifiers ?? [])
      : []) {
      const local = specifier?.local?.name;
      if (local !== undefined && REPOSITORY_SOURCE.test(source)) {
        repositories.set(local, {
          file: source,
          name: propertyName(specifier?.imported) ?? local,
        });
      }
    }
    const declaration = nodeAt(statement, "declaration") ?? statement;
    for (const { id, init } of declaration.declarations ?? []) {
      const name = propertyName(id);
      if (name !== undefined && init !== undefined && init !== null) {
        constants.set(name, init);
      }
    }
  }

  const rawSource = (name: string, seen: ReadonlyArray<string> = []): LayerSource | undefined => {
    const init = unwrapExpression(constants.get(name));
    return init?.type === "Identifier" && init.name !== undefined && !seen.includes(name)
      ? rawSource(init.name, [...seen, name])
      : repositories.get(name);
  };

  const exported = Array.flatMap(
    statements,
    (
      statement,
    ): ReadonlyArray<{
      readonly node: AstNode;
      readonly local: string | undefined;
      readonly name: string | undefined;
      readonly source: string | undefined;
    }> => {
      if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") {
        return [];
      }
      const source = propertyName(statement.source);
      const declared = Array.map(nodeAt(statement, "declaration")?.declarations ?? [], (node) => ({
        node,
        local: propertyName(node.id),
        name: propertyName(node.id),
        source,
      }));
      const specified = Array.flatMap(statement.specifiers ?? [], (node) =>
        node === null || node.exportKind === "type"
          ? []
          : [
              {
                node,
                local: propertyName(node.local),
                name: propertyName(nodeAt(node, "exported")),
                source,
              },
            ],
      );
      return [...declared, ...specified];
    },
  );

  const raw = new Map<string, RawLayer>();
  for (const { node, local = "", name = "", source } of exported) {
    const origin =
      source === undefined
        ? rawSource(local)
        : REPOSITORY_SOURCE.test(source)
          ? { file: source, name: local }
          : undefined;
    const key = `${origin?.file ?? ""}#${origin?.name ?? ""}`;
    if (origin !== undefined && (isLive(origin.name) || isLive(name)) && !raw.has(key)) {
      raw.set(key, { node, name });
    }
  }
  return [...raw.values()];
}

export const composeDomainLayers: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Flag a domain package's src/index.* that re-exports three or more `*Live` Layers from src/repo/** one by one, with or without a composed `*Live` Layer beside them. One or two raw Layers pass, and src/live.* is never checked.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedWorkspace(context.options, context.filename);
    if (
      file?.workspace.kind !== "domain" ||
      !INDEX_PATH.test(productionPath(file, context.filename) ?? "")
    ) {
      return {};
    }
    return {
      Program(program) {
        const raw = rawLayers(program);
        const [first] = raw;
        if (first === undefined || raw.length <= MAX_RAW_LAYERS) {
          return;
        }
        context.report({
          node: first.node,
          message: effectMessage(
            `${describeWorkspace(file)} exports ${raw.length} repository Layers one by one: ${Array.join(
              Array.map(raw, ({ name }) => `\`${name}\``),
              ", ",
            )}.`,
            "starship-effect/compose-domain-layers",
          ),
        });
      },
    };
  },
};
