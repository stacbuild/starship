import { Array } from "effect";
import { resolve as resolvePath } from "node:path";
import type { ErrorFlow } from "./error-flow.ts";
import { errorFlow } from "./error-flow.ts";
import { carriedError, listOf } from "./error-shape.ts";
import { errorTypes } from "./error-types.ts";
import { effectMessage } from "./meta.ts";
import { MODULE_OPTION_SCHEMA, moduleOptions } from "./module-files.ts";
import type { ModuleScope, Sited } from "./module-scope.ts";
import { moduleResolver, moduleRoot, nodeAt, nodesAt, walkScopes } from "./module-scope.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { propertyName } from "./rule.ts";
import { FUNCTION_NODES, unwrapExpression } from "./scope.ts";

const FACT_NODES: ReadonlySet<string> = new Set([
  "AssignmentExpression",
  "CallExpression",
  "ForOfStatement",
  "VariableDeclarator",
]);

const SUCCEED: ReadonlySet<string> = new Set(["Effect.succeed", "Effect.succeedSome"]);

const GENERATORS: ReadonlySet<string> = new Set([
  "Effect.fn",
  "Effect.fnUntraced",
  "Effect.fnUntracedEager",
  "Effect.gen",
]);

const POINT_FREE_HANDLERS: ReadonlySet<string> = new Set([
  "Effect.catch",
  "Effect.catchAll",
  "Effect.catchTag",
]);

type Finding = {
  readonly node: AstNode;
  readonly detail: string;
};

function usesEffect(program: AstNode): boolean {
  return Array.some(nodesAt(program, "body"), (statement) => {
    const source = statement.type === "ImportDeclaration" ? propertyName(statement.source) : "";
    return (
      source === "effect" ||
      source === "effect/Effect" ||
      Array.some(
        nodesAt(statement, "specifiers"),
        (specifier) => propertyName(specifier.imported) === "Effect",
      )
    );
  });
}

function generatorsOf(call: Sited, flow: ErrorFlow): ReadonlyArray<AstNode> {
  const callee = unwrapExpression(call.node.callee);
  const name =
    flow.calledEffect(call) ??
    (callee?.type === "CallExpression"
      ? flow.calledEffect({ node: callee, scope: call.scope })
      : undefined);
  return GENERATORS.has(name ?? "")
    ? Array.filter(nodesAt(call.node, "arguments"), ({ type }) => type === "FunctionExpression")
    : [];
}

type ScannedProgram = {
  readonly facts: ReadonlyArray<Sited>;
  readonly annotations: ReadonlyArray<Sited>;
  readonly returns: ReadonlyMap<AstNode, ReadonlyArray<Sited>>;
  readonly functionScopes: ReadonlyMap<AstNode, ModuleScope>;
};

function scanProgram(program: AstNode, file: string): ScannedProgram {
  const facts: Array<Sited> = [];
  const annotations: Array<Sited> = [];
  const returns = new Map<AstNode, Array<Sited>>();
  const functionScopes = new Map<AstNode, ModuleScope>();
  walkScopes(program, moduleRoot(file), (sited, owner) => {
    const { node, scope } = sited;
    if (FUNCTION_NODES.has(node.type)) {
      functionScopes.set(node, scope);
    } else if (FACT_NODES.has(node.type)) {
      facts.push(sited);
    } else if (node.type === "TSTypeReference") {
      annotations.push(sited);
    } else if (node.type === "ReturnStatement" && owner !== undefined) {
      const argument = nodeAt(node, "argument");
      if (argument !== undefined) {
        returns.set(owner, [...(returns.get(owner) ?? []), { node: argument, scope }]);
      }
    }
  });
  return { facts, annotations, returns, functionScopes };
}

function callFindings(
  call: Sited,
  flow: ErrorFlow,
  returns: ScannedProgram["returns"],
): ReadonlyArray<Finding> {
  const name = flow.calledEffect(call) ?? "";
  const args = Array.map(nodesAt(call.node, "arguments"), (node) => ({ node, scope: call.scope }));
  if (SUCCEED.has(name)) {
    return Array.flatMap(args.slice(0, 1), (argument) => {
      const shape = flow.shapeOf(argument);
      const error = carriedError(name === "Effect.succeedSome" ? listOf(shape) : shape);
      return error === undefined
        ? []
        : [{ node: call.node, detail: `\`${name}\` puts ${error} in the success channel.` }];
    });
  }
  if (POINT_FREE_HANDLERS.has(name)) {
    return Array.flatMap(args, (argument) => {
      const handler = flow.effectNameOf(argument) ?? "";
      return SUCCEED.has(handler)
        ? [
            {
              node: argument.node,
              detail: `\`${name}\` puts the error it catches in the success channel with \`${handler}\`.`,
            },
          ]
        : [];
    });
  }
  return Array.flatMap(generatorsOf(call, flow), (generator) =>
    Array.flatMap(returns.get(generator) ?? [], (value) => {
      const error = carriedError(flow.shapeOf(value));
      return error === undefined
        ? []
        : [{ node: value.node, detail: `This return puts ${error} in the success channel.` }];
    }),
  );
}

export const noErrorInSuccessChannel: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Error, DOMException, Schema.TaggedError, Schema.Error, Data.TaggedError, and Data.Error values in the success channel of an Effect, in every package kind and in tests: in the first type argument of an Effect.Effect or Effect.fn.Return annotation, also through type aliases, containers, and classes imported from another file of the repository; and in Effect.succeed or a return of Effect.gen, Effect.fn, or Effect.fnUntraced, whether the code constructs the error, received it in an Effect.catch* handler, or read it from the `.failure` of a Result or the `.cause` of an Exit. A Result, Exit, or Cause may be the whole success value, but never a field or an element of it, and Result.Failure and Exit.Failure count as errors everywhere.",
    },
    schema: [MODULE_OPTION_SCHEMA],
  },
  create(context) {
    return {
      Program(program) {
        if (!usesEffect(program)) {
          return;
        }
        const { facts, annotations, returns, functionScopes } = scanProgram(
          program,
          resolvePath(context.filename),
        );
        const resolve = moduleResolver(moduleOptions(context.options));
        const types = errorTypes(resolve);
        const flow = errorFlow({ resolve, types, facts, returns, functionScopes });
        const findings = [
          ...Array.flatMap(annotations, (annotation): ReadonlyArray<Finding> => {
            const error = types.successError(annotation);
            return error === undefined
              ? []
              : [
                  {
                    node: annotation.node,
                    detail: `This Effect type holds ${error} in its success channel.`,
                  },
                ];
          }),
          ...Array.flatMap(facts, (fact) =>
            fact.node.type === "CallExpression" ? callFindings(fact, flow, returns) : [],
          ),
        ];
        for (const { node, detail } of findings) {
          context.report({
            node,
            message: effectMessage(detail, "starship-effect/no-error-in-success-channel"),
          });
        }
      },
    };
  },
};
