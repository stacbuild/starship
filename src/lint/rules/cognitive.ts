import type { AstNode } from "./ast.ts";
import { childNodes, FUNCTION_TYPES, LOOP_KINDS } from "./branches.ts";

type ComplexitySite = {
  readonly kind: string;
  readonly line: number;
  readonly points: number;
};

type Visit = (node: AstNode | null | undefined, nesting: number) => void;

type Add = (node: AstNode, kind: string, points: number) => void;

const MAX_LISTED_SITES = 8;

const isLogical = (node: AstNode): boolean =>
  node.type === "LogicalExpression" && (node.operator === "&&" || node.operator === "||");

const withoutParens = (node: AstNode | null | undefined): AstNode | null | undefined =>
  node?.type === "ParenthesizedExpression" ? withoutParens(node.expression) : node;

function scoreIf(node: AstNode, nesting: number, visit: Visit, add: Add): void {
  const otherwise = node.alternate ?? undefined;
  for (const child of childNodes(node)) {
    if (child !== otherwise) {
      visit(child, child === node.test ? nesting : nesting + 1);
    }
  }
  if (otherwise?.type === "IfStatement") {
    add(otherwise, "else if", 1);
    scoreIf(otherwise, nesting, visit, add);
  } else if (otherwise !== undefined) {
    add(otherwise, "else", 1);
    visit(otherwise, nesting + 1);
  }
}

function scoreLogical(root: AstNode, nesting: number, visit: Visit, add: Add): void {
  let previous: string | undefined;
  const flatten = (operand: AstNode | null | undefined): void => {
    const node = withoutParens(operand);
    if (node === undefined || node === null || !isLogical(node)) {
      visit(node, nesting);
      return;
    }
    flatten(node.left);
    if (node.operator !== previous) {
      add(node, node.operator ?? "", 1);
      previous = node.operator;
    }
    flatten(node.right);
  };
  flatten(root);
}

function isNested(node: AstNode, child: AstNode): boolean {
  switch (node.type) {
    case "ConditionalExpression":
      return child !== node.test;
    case "SwitchStatement":
      return child !== node.discriminant;
    default:
      return child === node.body;
  }
}

function nestingKind(node: AstNode): string | undefined {
  switch (node.type) {
    case "ConditionalExpression":
      return "?:";
    case "SwitchStatement":
      return "switch";
    case "CatchClause":
      return "catch";
    default:
      return LOOP_KINDS.get(node.type);
  }
}

function labeledJump(node: AstNode): string | undefined {
  if (node.label === undefined || node.label === null) {
    return undefined;
  }
  switch (node.type) {
    case "BreakStatement":
      return "labeled break";
    case "ContinueStatement":
      return "labeled continue";
    default:
      return undefined;
  }
}

export function complexitySites(fn: AstNode): ReadonlyArray<ComplexitySite> {
  const sites: Array<ComplexitySite> = [];
  const add: Add = (node, kind, points) => {
    sites.push({ kind, line: node.loc?.start.line ?? 0, points });
  };
  const visit: Visit = (node, nesting) => {
    if (node === undefined || node === null || FUNCTION_TYPES.has(node.type)) {
      return;
    }
    if (node.type === "IfStatement") {
      add(node, "if", 1 + nesting);
      scoreIf(node, nesting, visit, add);
      return;
    }
    if (isLogical(node)) {
      scoreLogical(node, nesting, visit, add);
      return;
    }
    const kind = nestingKind(node);
    const jump = labeledJump(node);
    if (kind !== undefined) {
      add(node, kind, 1 + nesting);
    } else if (jump !== undefined) {
      add(node, jump, 1);
    }
    for (const child of childNodes(node)) {
      visit(child, kind !== undefined && isNested(node, child) ? nesting + 1 : nesting);
    }
  };
  for (const child of childNodes(fn)) {
    visit(child, 0);
  }
  return sites.toSorted((a, b) => a.line - b.line);
}

export function complexityOf(sites: ReadonlyArray<ComplexitySite>): number {
  return sites.reduce((sum, site) => sum + site.points, 0);
}

export function formatComplexitySites(sites: ReadonlyArray<ComplexitySite>): string {
  const listed = sites
    .slice(0, MAX_LISTED_SITES)
    .map(
      (site, index) => `${index === 0 ? "line " : ""}${site.line} (${site.kind} +${site.points})`,
    );
  const more = sites.length - MAX_LISTED_SITES;
  return `Increments: ${[...listed, ...(more > 0 ? [`and ${more} more`] : [])].join(", ")}.`;
}
