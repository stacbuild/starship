import { Array } from "effect";
import { effectMessage } from "./meta.ts";
import { nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { memberAccess, propertyName } from "./rule.ts";
import {
  childNodes,
  describeWorkspace,
  productionPath,
  SCOPE_OPTION_SCHEMA,
  scopedWorkspace,
  unwrapExpression,
} from "./scope.ts";

const MAX_RAW_LAYERS = 2;

const INDEX_PATH = /^src\/index\.[^/]+$/;

const REPOSITORY_SOURCE = /^\.\/repo\//;

const LIVE_SOURCE = /^\.\/live(?:\.[cm]?[jt]sx?)?$/;

const LIVE_NAME = /Live$/;

const COMPOSERS: ReadonlySet<string> = new Set(["merge", "mergeAll", "provide", "provideMerge"]);

type RawLayer = { readonly node: AstNode; readonly name: string };

type IndexExports = {
  readonly raw: ReadonlyArray<RawLayer>;
  readonly composed: boolean;
};

const isLive = (name: string | undefined): boolean => name !== undefined && LIVE_NAME.test(name);

function identifiers(node: AstNode): ReadonlyArray<string> {
  return [
    ...(node.type === "Identifier" && node.name !== undefined ? [node.name] : []),
    ...Array.flatMap(
      childNodes(node, (key) => key === "typeAnnotation"),
      identifiers,
    ),
  ];
}

function composes(node: AstNode): boolean {
  const access = memberAccess(node);
  return (
    (access?.obj === "Layer" && COMPOSERS.has(access.prop)) ||
    Array.some(
      childNodes(node, () => false),
      composes,
    )
  );
}

function indexExports(program: AstNode): IndexExports {
  const statements = nodesAt(program, "body");
  const repositories = new Map<string, string>();
  const live = new Set<string>();
  const constants = new Map<string, AstNode>();
  for (const statement of statements) {
    const source = propertyName(statement.source) ?? "";
    for (const specifier of statement.type === "ImportDeclaration"
      ? (statement.specifiers ?? [])
      : []) {
      const local = specifier?.local?.name;
      if (local !== undefined && REPOSITORY_SOURCE.test(source)) {
        repositories.set(local, propertyName(specifier?.imported) ?? local);
      } else if (local !== undefined && LIVE_SOURCE.test(source)) {
        live.add(local);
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

  const rawSource = (name: string): string | undefined => {
    const init = unwrapExpression(constants.get(name));
    return init?.type === "Identifier" && init.name !== undefined && init.name !== name
      ? rawSource(init.name)
      : repositories.get(name);
  };

  const reachesLayer = (name: string, seen: ReadonlyArray<string>): boolean => {
    const init = constants.get(name);
    return (
      repositories.has(name) ||
      live.has(name) ||
      (init !== undefined &&
        !seen.includes(name) &&
        Array.some(identifiers(init), (next) => reachesLayer(next, [...seen, name])))
    );
  };

  const isFacade = (name: string): boolean => {
    const init = constants.get(name);
    return live.has(name) || (init !== undefined && composes(init) && reachesLayer(name, []));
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

  const raw = Array.flatMap(exported, ({ node, local = "", name = "", source }) => {
    const origin =
      source === undefined ? rawSource(local) : REPOSITORY_SOURCE.test(source) ? local : undefined;
    return origin !== undefined && (isLive(origin) || isLive(name)) ? [{ node, name }] : [];
  });
  const composed =
    Array.some(
      exported,
      ({ local, name, source }) =>
        isLive(name) &&
        (source === undefined ? local !== undefined && isFacade(local) : LIVE_SOURCE.test(source)),
    ) ||
    Array.some(
      statements,
      ({ type, source }) =>
        type === "ExportAllDeclaration" && LIVE_SOURCE.test(propertyName(source) ?? ""),
    );
  return { raw, composed };
}

export const composeDomainLayers: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Flag a domain package's src/index.* that re-exports three or more `*Live` Layers from src/repo/** one by one and exports no composed `*Live` Layer. One or two raw Layers pass, and src/live.* is never checked.",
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
        const { raw, composed } = indexExports(program);
        const [first] = raw;
        if (first === undefined || raw.length <= MAX_RAW_LAYERS || composed) {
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
