import { Array, Order } from "effect";
import type { AstNode } from "./ast.ts";
import { childNodes, FUNCTION_TYPES, LOOP_KINDS } from "./branches.ts";

export type ComplexitySite = {
  readonly kind: string;
  readonly line: number;
  readonly points: number;
  readonly jsx?: boolean;
};

type Visit = (node: AstNode | null | undefined, nesting: number, inSlot?: boolean) => void;

type Add = (node: AstNode, kind: string, points: number, jsx?: boolean) => void;

const MAX_LISTED_SITES = 8;

const isLogical = (node: AstNode): boolean =>
  node.type === "LogicalExpression" && (node.operator === "&&" || node.operator === "||");

const withoutParens = (node: AstNode | null | undefined): AstNode | null | undefined =>
  node?.type === "ParenthesizedExpression" ? withoutParens(node.expression) : node;

function rendersJsx(operand: AstNode | null | undefined): boolean {
  const node = withoutParens(operand);
  switch (node?.type) {
    case "JSXElement":
    case "JSXFragment":
      return true;
    case "ConditionalExpression":
      return Array.some(childNodes(node), (child) => child !== node.test && rendersJsx(child));
    case "LogicalExpression":
      return rendersJsx(node.left) || rendersJsx(node.right);
    default:
      return false;
  }
}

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

function scoreLogical(root: AstNode, nesting: number, jsx: boolean, visit: Visit, add: Add): void {
  let previous: string | undefined;
  const flatten = (operand: AstNode | null | undefined): void => {
    const node = withoutParens(operand);
    if (node === undefined || node === null || !isLogical(node)) {
      visit(node, nesting);
      return;
    }
    flatten(node.left);
    if (node.operator !== previous) {
      add(node, node.operator ?? "", 1, jsx);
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
  const add: Add = (node, kind, points, jsx = false) => {
    sites.push({ kind, line: node.loc?.start.line ?? 0, points, jsx });
  };
  const visit: Visit = (node, nesting, inSlot = false) => {
    if (node === undefined || node === null || FUNCTION_TYPES.has(node.type)) {
      return;
    }
    if (node.type === "IfStatement") {
      add(node, "if", 1 + nesting);
      scoreIf(node, nesting, visit, add);
      return;
    }
    if (isLogical(node)) {
      scoreLogical(node, nesting, inSlot || rendersJsx(node), visit, add);
      return;
    }
    const kind = nestingKind(node);
    const jump = labeledJump(node);
    if (kind !== undefined) {
      add(
        node,
        kind,
        1 + nesting,
        node.type === "ConditionalExpression" && (inSlot || rendersJsx(node)),
      );
    } else if (jump !== undefined) {
      add(node, jump, 1);
    }
    const slot =
      node.type === "JSXExpressionContainer" || (inSlot && node.type === "ParenthesizedExpression");
    for (const child of childNodes(node)) {
      visit(child, kind !== undefined && isNested(node, child) ? nesting + 1 : nesting, slot);
    }
  };
  for (const child of childNodes(fn)) {
    visit(child, 0);
  }
  return Array.sort(
    sites,
    Order.make<ComplexitySite>((left, right) =>
      left.line < right.line ? -1 : left.line > right.line ? 1 : 0,
    ),
  );
}

export function complexityOf(sites: ReadonlyArray<ComplexitySite>): number {
  return Array.reduce(sites, 0, (sum, site) => sum + site.points);
}

export function formatComplexitySites(sites: ReadonlyArray<ComplexitySite>): string {
  const listed = Array.map(
    sites.slice(0, MAX_LISTED_SITES),
    (site, index) => `${index === 0 ? "line " : ""}${site.line} (${site.kind} +${site.points})`,
  );
  const more = sites.length - MAX_LISTED_SITES;
  return `Increments: ${Array.join([...listed, ...(more > 0 ? [`and ${more} more`] : [])], ", ")}.`;
}
