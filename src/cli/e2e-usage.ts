import { Array } from "effect";
import { parseSync } from "oxc-parser";
import type { AstNode } from "../lint/rules/ast.ts";
import { memberName } from "../lint/rules/ast.ts";
import { isAstNode, walkAst } from "../lint/rules/branches.ts";
import type { HttpRequest } from "./e2e-paths.ts";
import { httpRequests } from "./e2e-requests.ts";
import { createValues, isWholeText } from "./e2e-values.ts";

export type SourceFile = {
  readonly file: string;
  readonly source: string;
};

export type E2eUsage = {
  readonly members: ReadonlySet<string>;
  readonly calls: ReadonlySet<string>;
  readonly strings: ReadonlySet<string>;
  readonly requests: ReadonlyArray<HttpRequest>;
};

export function parseProgram({ file, source }: SourceFile): AstNode | undefined {
  const parsed = parseSync(file, source);
  const program: unknown = parsed.program;
  return parsed.errors.length > 0 || !isAstNode(program) ? undefined : program;
}

export function collectUsage(files: ReadonlyArray<SourceFile>): E2eUsage {
  const members = new Set<string>();
  const calls = new Set<string>();
  const strings = new Set<string>();
  const programs = Array.flatMap(files, (file) => {
    const program = parseProgram(file);
    return program === undefined ? [] : [program];
  });
  const values = createValues(programs);
  for (const program of programs) {
    walkAst(program, (node, ancestors) => {
      if (isWholeText(node, ancestors)) {
        for (const text of values.texts({ node, scope: [...ancestors] })) {
          strings.add(text);
        }
      }
      const group = node.type === "MemberExpression" ? node.object : undefined;
      const endpoint = node.type === "MemberExpression" ? memberName(node) : undefined;
      const groupName = group?.type === "MemberExpression" ? memberName(group) : undefined;
      if (groupName !== undefined && endpoint !== undefined) {
        members.add(`${groupName}.${endpoint}`);
      }
      const called =
        node.type === "CallExpression" && node.callee?.type === "MemberExpression"
          ? memberName(node.callee)
          : undefined;
      if (called !== undefined) {
        calls.add(called);
      }
    });
  }
  return { members, calls, strings, requests: httpRequests(programs) };
}
