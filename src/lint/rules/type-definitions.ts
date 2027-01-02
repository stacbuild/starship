import { Array, Option, String } from "effect";
import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import type { AstNode, RuleDefinition, SourceRange } from "./ast.ts";
import { isAstNode, walkAst } from "./branches.ts";

const DECLARATION_FILE = /\.d\.[cm]?ts$/i;

const INTERFACE_KEYWORD = /interface\s*$/;

function enclosing(node: AstNode): ReadonlyArray<AstNode> {
  const parents: Array<AstNode> = [];
  for (let at = node.parent; at !== undefined && at !== null; at = at.parent) {
    parents.push(at);
  }
  return parents;
}

const isModule = (node: AstNode): boolean => node.type === "TSModuleDeclaration";

const isAugmentation = (node: AstNode): boolean =>
  isModule(node) && (node.kind === "global" || node.id?.type === "Literal");

function declaredTimes(node: AstNode, name: string): number {
  const scope = Option.getOrUndefined(
    Array.findFirst(enclosing(node), ({ type }) => type === "Program" || type === "TSModuleBlock"),
  );
  const body: unknown = scope?.body;
  const statements: ReadonlyArray<unknown> = Array.isArray(body) ? body : [];
  return Array.filter(
    statements,
    (statement) => isAstNode(statement) && (statement.declaration ?? statement).id?.name === name,
  ).length;
}

function namesThisType(node: AstNode): boolean {
  let found = false;
  walkAst(node, ({ type }) => {
    found ||= type === "TSThisType";
  });
  return found;
}

const sliceOf = (text: string, [start, end]: SourceRange): string => String.slice(start, end)(text);

function typeAliasOf(node: AstNode, text: string): string | undefined {
  const name = node.id?.name;
  const body = isAstNode(node.body) ? node.body.range : undefined;
  if (
    name === undefined ||
    body === undefined ||
    node.range === undefined ||
    node.id?.range === undefined ||
    node.parent?.type === "ExportDefaultDeclaration" ||
    Array.some(enclosing(node), isModule) ||
    declaredTimes(node, name) > 1 ||
    namesThisType(node)
  ) {
    return undefined;
  }
  const keyword = String.slice(node.range[0], node.id.range[0])(text);
  const parameters = node.typeParameters?.range;
  const bases = Array.flatMap(node.extends ?? [], (base) =>
    base?.range === undefined ? [] : [sliceOf(text, base.range)],
  );
  return INTERFACE_KEYWORD.test(keyword)
    ? `${String.replace(INTERFACE_KEYWORD, "type ")(keyword)}${name}${parameters === undefined ? "" : sliceOf(text, parameters)} = ${Array.join([...bases, sliceOf(text, body)], " & ")};`
    : undefined;
}

export const consistentTypeDefinitions: RuleDefinition = {
  meta: {
    type: "suggestion",
    fixable: "code",
    docs: {
      description:
        "Declare object types with type, not interface, except inside declare global and declare module blocks, where TypeScript merges interfaces only. --fix rewrites an interface that nothing merges with.",
    },
    schema: [],
  },
  create(context) {
    return {
      TSInterfaceDeclaration(node) {
        if (Array.some(enclosing(node), isAugmentation)) {
          return;
        }
        const { range } = node;
        const alias = DECLARATION_FILE.test(context.filename)
          ? undefined
          : typeAliasOf(node, context.sourceCode.getText());
        const message = formatOxlintMessage(
          `\`${node.id?.name ?? "default"}\` is an interface; declare it with \`type\`.`,
          LINT_RULE_META["starship/consistent-type-definitions"],
        );
        context.report(
          alias === undefined || range === undefined
            ? { node, message }
            : { node, message, fix: (fixer) => fixer.replaceTextRange(range, alias) },
        );
      },
    };
  },
};
