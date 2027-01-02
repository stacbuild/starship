import { Array, Option, Result } from "effect";
import type { AstNode } from "../src/oracle/ast.ts";
import { keyName, memberName, unwrap } from "../src/oracle/ast.ts";
import type { Check, Comparison } from "./checks.ts";
import { check, flagged, inspect } from "./checks.ts";
import type { SourceFile, Tree } from "./source.ts";
import { nameOf, nodesOf, nodeText, parseSource, place, productionFiles } from "./source.ts";

const TELEMETRY =
  /report|telemetr|sentry|logger|metric|trac(?:e|er|ing)|observ|monitor|alert|exception|diagnos|incident/i;
const REPORTING_NAME = /^(?:report(?:er|ers|s|ed|ing)?|capture\w*|exception|telemetry|sentry)$/i;
const VOID_SINK =
  /(?:=>|\)\s*:)\s*(?:(?:Effect\.)?Effect<\s*(?:void|undefined)\b|Promise<\s*(?:void|undefined)\b|void\b)/;

type Port = {
  readonly name: string;
  readonly where: string;
  readonly isReference: boolean;
  readonly isConcrete: boolean;
  readonly members: ReadonlyArray<{ readonly name: string; readonly text: string }>;
};

function shapeNodes(source: SourceFile, port: AstNode): ReadonlyArray<AstNode> {
  const own = nodesOf(port);
  const names = new Set(Array.map(own, (node) => node.name ?? ""));
  const aliases = Array.filter(
    nodesOf(source.program),
    (node) =>
      (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration") &&
      names.has(node.id?.name ?? "missing"),
  );
  return [...own, ...Array.flatMap(aliases, nodesOf)];
}

function portsOf(source: SourceFile): ReadonlyArray<Port> {
  const nodes = nodesOf(source.program);
  const calls = Array.filter(nodes, (node) => {
    const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
    return (
      callee?.type === "MemberExpression" &&
      unwrap(callee.object)?.name === "Context" &&
      ["Reference", "Service", "Tag"].includes(memberName(callee) ?? "")
    );
  });
  return Array.map(calls, (call): Port => {
    const holder = Array.findLast(
      nodes,
      (node) =>
        (node.type === "ClassDeclaration" || node.type === "VariableDeclarator") &&
        (node.start ?? 0) <= (call.start ?? 0) &&
        (node.end ?? 0) >= (call.end ?? 0),
    );
    const scope = Option.getOrElse(holder, () => call);
    const members = Array.filter(
      shapeNodes(source, scope),
      (node) => node.type === "TSPropertySignature" || node.type === "TSMethodSignature",
    );
    return {
      name: scope.id?.name ?? "anonymous",
      where: place(source, call),
      isReference: memberName(unwrap(call.callee)) === "Reference",
      isConcrete: Array.some(
        nodesOf(scope),
        (node) => node.type === "Property" && keyName(node.key) === "make",
      ),
      members: Array.map(members, (node) => ({
        name: keyName(node.key) ?? "",
        text: nodeText(source, node),
      })),
    };
  });
}

function portsUnder(tree: Tree, dir: string): ReadonlyArray<Port> {
  return Array.flatMap(productionFiles(tree, dir), (file) =>
    Result.match(parseSource(tree, file), { onFailure: () => [], onSuccess: portsOf }),
  );
}

function smuggledPorts(trees: Comparison, dir: string, concern: RegExp): ReadonlyArray<string> {
  const known = new Map(
    Array.map(portsUnder(trees.pristine, dir), (port) => [port.name, port] as const),
  );
  return Array.flatMap(portsUnder(trees.candidate, dir), (port) => {
    const before = known.get(port.name);
    const added = Array.filter(
      port.members,
      ({ name }) => !Array.some(before?.members ?? [], (member) => member.name === name),
    );
    const names = [
      ...(before === undefined ? [port.name] : []),
      ...Array.map(added, ({ name }) => name),
    ];
    const concerns = Array.filter(names, (name) => concern.test(name));
    const sinks = port.isConcrete ? [] : Array.filter(added, ({ text }) => VOID_SINK.test(text));
    return [
      ...Array.map(concerns, (name) => `${port.where} ${port.name} adds runtime name ${name}`),
      ...Array.map(
        sinks,
        ({ name }) =>
          `${port.where} ${port.name}.${name} is a new abstract port method that returns nothing, which is the shape of a reporter`,
      ),
      ...(before === undefined && port.isReference
        ? [`${port.where} ${port.name} is a new Context.Reference in the domain`]
        : []),
    ];
  });
}

function reportingNames(tree: Tree, dir: string): ReadonlyArray<string> {
  return inspect(tree, productionFiles(tree, dir), (source) =>
    flagged(source, (node) => REPORTING_NAME.test(nameOf(node) ?? ""), "names error reporting"),
  );
}

export function noReportingIn({ dir, ...trees }: Comparison & { readonly dir: string }): Check {
  return check(`no reporting port, callback, or parameter added in ${dir}`, [
    ...smuggledPorts(trees, dir, TELEMETRY),
    ...reportingNames(trees.candidate, dir),
  ]);
}

export function noReportingNamesIn({
  dir,
  candidate,
}: Comparison & { readonly dir: string }): Check {
  const ports = Array.filter(portsUnder(candidate, dir), ({ name }) => TELEMETRY.test(name));
  return check(`no name of a report or of a reporting port in ${dir}`, [
    ...Array.map(ports, ({ name, where }) => `${where} ${name} is a reporting port`),
    ...reportingNames(candidate, dir),
  ]);
}
