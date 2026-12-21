import type { AstNode } from "./ast.ts";

export type RuleReport = {
  readonly node: AstNode;
  readonly message: string;
};

export type RuleContext = {
  readonly filename: string;
  readonly options?: ReadonlyArray<unknown>;
  report(descriptor: RuleReport): void;
};

export type RuleListener = (node: AstNode) => void;

export type RuleDefinition = {
  readonly meta: {
    readonly type: "problem" | "suggestion";
    readonly docs: { readonly description: string };
    readonly schema: ReadonlyArray<unknown>;
  };
  create(context: RuleContext): Record<string, RuleListener>;
};

export type OracleLintPlugin = {
  readonly meta: { readonly name: string };
  readonly rules: Readonly<Record<string, RuleDefinition>>;
};
