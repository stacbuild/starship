import { Function } from "effect";
import type { AstNode } from "./ast.ts";
import { single } from "./ast.ts";
import { declarationOf, isValue, ORACLE_MODULE, valueOf } from "./scope.ts";
import type { StaticLookup } from "./static-text.ts";
import { findStaticProperty, staticText } from "./static-text.ts";

type LawText = { readonly node: AstNode; readonly text: string };

export function isOraclePropertyCall(node: AstNode): boolean {
  return isValue(valueOf(node.callee), ORACLE_MODULE, "oracleProperty");
}

const constLookup: StaticLookup = (identifier) => {
  const declaration = declarationOf(identifier);
  return declaration?.kind === "variable" &&
    declaration.declarationKind === "const" &&
    declaration.path?.length === 0
    ? single(declaration.node.init)
    : undefined;
};

export const lawText: {
  (field: string): (call: AstNode) => LawText | undefined;
  (call: AstNode, field: string): LawText | undefined;
} = Function.dual(2, (call: AstNode, field: string): LawText | undefined => {
  const law = findStaticProperty(call.arguments?.[0], "law", constLookup);
  if (law.kind !== "found") {
    return undefined;
  }
  const value = findStaticProperty(law.value, field, constLookup);
  if (value.kind !== "found") {
    return undefined;
  }
  const text = staticText(value.value, constLookup);
  return text === undefined ? undefined : { node: value.value, text };
});
