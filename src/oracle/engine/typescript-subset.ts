import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import type { Expression, VariableDeclarator } from "oxc-parser";
import type { AstNode } from "../ast.ts";
import { single } from "../ast.ts";

const LIBRARY = "dist/typescript/lib/typescript.cjs";
const BODY_START = "((module) => {";
const BODY_END = "})({ get exports()";

export const FRAMEWORK_READERS: ReadonlyArray<string> = [
  "oracle-gaps/declarations.mjs",
  "oracle-gaps/native-source.mjs",
  "oracle-gaps/owners.mjs",
  "oracle-gaps/schemata.mjs",
  "oracle-gaps/typecheck.mjs",
];
const READ_NAME = /\bts\s*\.\s*(?<name>[A-Za-z]\w*)/g;
const ENGINE_NAMES: ReadonlyArray<string> = [
  "bindSourceFile",
  "createNameResolver",
  "getLineAndCharacterOfPosition",
  "getSourceFileOfNode",
  "getTokenPosOfNode",
  "idText",
  "objectAllocator",
];
const PROGRAM_NAMES: ReadonlySet<string> = new Set([
  "createCompilerHost",
  "createProgram",
  "getModeForUsageLocation",
]);

const UNUSED_STATEMENT =
  /^(?:registerCodeFix|registerRefactor|setObjectAllocator|module\.exports|0 && |"use strict")/;
const PURE_EXPRESSIONS: ReadonlySet<Expression["type"]> = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "Identifier",
  "Literal",
  "TemplateLiteral",
]);

const HEADER = [
  'import { createRequire } from "node:module";',
  "const require = createRequire(import.meta.url);",
  'const __filename = "/typescript.js";',
  'const __dirname = "/";',
].join("\n");

const libraryBody = (oracles: string): string => {
  const text = readFileSync(join(oracles, LIBRARY), "utf8");
  const start = text.indexOf(BODY_START);
  const end = text.lastIndexOf(BODY_END);
  if (start < 0 || end < 0) {
    throw new Error(`${LIBRARY} of @tanstack/oracles is not the bundle that this engine knows`);
  }
  return text.slice(start + BODY_START.length, end);
};

const readNames = (oracles: string): ReadonlySet<string> => {
  const read = FRAMEWORK_READERS.flatMap((reader) => {
    const text = readFileSync(join(oracles, reader), "utf8");
    return Array.from(text.matchAll(READ_NAME), ({ groups }) => groups?.["name"] ?? "");
  });
  return new Set([...ENGINE_NAMES, ...read].filter((name) => !PROGRAM_NAMES.has(name)));
};

const filledName = (expression: Expression): string | undefined => {
  let target: AstNode | null | undefined = single(expression);
  if (target?.type === "CallExpression") {
    target = target.arguments?.[0];
  }
  while (target !== undefined && target !== null && target.type !== "Identifier") {
    target = target.object ?? target.left ?? target.expression;
  }
  return target?.name;
};

const declarationText = (
  body: string,
  { id, init }: VariableDeclarator,
  fillers: ReadonlyArray<string>,
): string => {
  const name = body.slice(id.start, id.end);
  const value = init === null ? "undefined" : body.slice(init.start, init.end);
  if (fillers.length > 0) {
    return `var ${name} = /* @__PURE__ */ (() => { var ${name} = ${value};\n${fillers.join("\n")}\nreturn ${name}; })();`;
  }
  return init === null || PURE_EXPRESSIONS.has(init.type)
    ? `var ${name} = ${value};`
    : `var ${name} = /* @__PURE__ */ (() => (${value}))();`;
};

export const typescriptSubset = (oracles: string): string => {
  const body = libraryBody(oracles);
  const { program, errors } = parseSync("typescript.js", body, { sourceType: "script" });
  if (errors.length > 0) {
    throw new Error(`${LIBRARY} does not parse: ${errors[0]?.message}`);
  }
  const variables: Array<VariableDeclarator> = [];
  const others: Array<string> = [];
  const fillers = new Map<string, Array<string>>();
  for (const statement of program.body) {
    const text = body.slice(statement.start, statement.end);
    if (statement.type === "VariableDeclaration") {
      variables.push(...statement.declarations);
    } else if (statement.type !== "ExpressionStatement") {
      others.push(text);
    } else if (!UNUSED_STATEMENT.test(text)) {
      const name = filledName(statement.expression) ?? "";
      fillers.set(name, [...(fillers.get(name) ?? []), text]);
    }
  }
  const declared = variables.map((variable) =>
    declarationText(
      body,
      variable,
      fillers.get(body.slice(variable.id.start, variable.id.end)) ?? [],
    ),
  );
  const names = [...readNames(oracles)].join(", ");
  return [HEADER, ...declared, ...others, `export default { ${names} };`].join("\n");
};
