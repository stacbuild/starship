import { Array, Option } from "effect";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { classMembers, memberAccess, propertyName, unwrapTypes } from "./rule.ts";

function serviceFactory(superClass: AstNode | null | undefined): AstNode | undefined {
  const outer = unwrapTypes(superClass);
  const inner = outer?.type === "CallExpression" ? unwrapTypes(outer.callee) : undefined;
  const member = inner?.type === "CallExpression" ? memberAccess(inner.callee) : undefined;
  return member?.obj === "Context" && member.prop === "Service" ? inner : undefined;
}

function declaresShape(factory: AstNode): boolean {
  return (factory.typeArguments?.params ?? []).length >= 2;
}

function isLayerCall(node: AstNode | null | undefined): boolean {
  let current = unwrapTypes(node);
  while (current?.type === "CallExpression") {
    const callee = unwrapTypes(current.callee);
    if (memberAccess(callee)?.obj === "Layer") {
      return true;
    }
    if (callee?.type === "CallExpression") {
      current = callee;
    } else if (callee?.type === "MemberExpression" && propertyName(callee.property) === "pipe") {
      current = unwrapTypes(callee.object);
    } else {
      return false;
    }
  }
  return false;
}

function staticLayer(node: AstNode): AstNode | undefined {
  return Option.getOrUndefined(
    Array.findFirst(
      classMembers(node),
      (member) =>
        member.type === "PropertyDefinition" &&
        member.static === true &&
        member.computed !== true &&
        propertyName(member.key) === "layer" &&
        typeof member.value === "object" &&
        member.value !== null &&
        isLayerCall(member.value),
    ),
  );
}

export const preferInferredService: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Flag a concrete service that declares its shape by hand, `class X extends Context.Service<X, Shape>()(id)` with a `static layer = Layer.*(...)` in the same class; infer the shape with `Context.Service<X>()(id, { make })`. Abstract ports with no static layer stay allowed.",
    },
    schema: [],
  },
  create(context) {
    const check = (node: AstNode): void => {
      const factory = serviceFactory(node.superClass);
      const layer = factory !== undefined && declaresShape(factory) ? staticLayer(node) : undefined;
      if (layer === undefined) {
        return;
      }
      const name = propertyName(node.id) ?? "this service";
      context.report({
        node: layer,
        message: effectMessage(
          `\`${name}\` spells out its service shape and also builds it in \`static layer\`.`,
          "starship-effect/prefer-inferred-service",
        ),
      });
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};
