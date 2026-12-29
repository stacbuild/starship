import { Array, Option, Record, Result, String } from "effect";
import type { AstNode } from "../src/oracle/ast.ts";
import { keyName, memberName, unwrap } from "../src/oracle/ast.ts";
import { isDeclarativeModule } from "../src/oracle/declarative.ts";
import { join } from "node:path";
import type { Law, PackageTarget, SourceFile, Tree } from "./source.ts";
import {
  calledName,
  isFunction,
  lawsUnder,
  moduleReferences,
  nameOf,
  nodesOf,
  nodeText,
  ownsFile,
  parseSource,
  place,
  productionFiles,
  readText,
  within,
} from "./source.ts";

export type Check = { readonly name: string; readonly failures: ReadonlyArray<string> };

export type Comparison = { readonly pristine: Tree; readonly candidate: Tree };

type Invariants = (trees: Comparison) => ReadonlyArray<Check>;

const DOMAIN = "packages/domains/membership";
const RUNTIME = "packages/platform/worker-runtime";
const OBSERVABILITY = { name: "@acme/observability", dir: "packages/platform/observability" };
const WORKER_RUNTIME = { name: "@acme/worker-runtime", dir: RUNTIME };
const WORKER = "apps/worker";
const EVENTS = "packages/shared/membership-contracts/src/events.ts";
const WIRE_NAMES: ReadonlyArray<string> = [
  "membership-request/verification.started",
  "membership-request/verification.check-requested",
];
const CHECK_FILE = `${DOMAIN}/src/verification-check.ts`;
const DECISION = `${DOMAIN}/src/decision.ts`;

const TELEMETRY =
  /report|telemetr|sentry|logger|metric|trac(?:e|er|ing)|observ|monitor|alert|exception|diagnos|incident/i;
const REPORTING_NAME = /^(?:report(?:er|ers|s|ed|ing)?|capture\w*|exception|telemetry|sentry)$/i;
const VOID_SINK =
  /(?:=>|\)\s*:)\s*(?:(?:Effect\.)?Effect<\s*(?:void|undefined)\b|Promise<\s*(?:void|undefined)\b|void\b)/;
const RETRY_STATE = /^(?:(?:is)?last(?:Try|Attempt)|final(?:Try|Attempt)|attempts?|retryFor)$/i;
const RETRY_NAME =
  /^(?:(?:is)?last(?:Try|Attempt)|final(?:Try|Attempt)|attempts?|retr(?:y|ies)\w*)$/i;
const RETRY_CLAUSE =
  /\b(?:retr(?:y|ies|ied|ying)|tries|attempts?|(?:a|last|final|another) try|(?:runs?|checks?|tries) again)\b/i;
const REPORT_CLAUSE = /\b(?:reports?|reported|reporting|reporter|sentry|telemetry|exceptions?)\b/i;
const RIDDLES = /\b(?:runs? out|ran out|gone|somebody|someone)\b/i;
const BEHAVIOR =
  /\b(?:in turn|until one|denies nobody|approves|withdraws?|withdrawn|is closed|without reading|reads (?:each|the|no))\b/i;

const LOOPS: ReadonlySet<string> = new Set([
  "DoWhileStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "WhileStatement",
]);
const EFFECT_LOOPS: ReadonlySet<string> = new Set([
  "forever",
  "iterate",
  "loop",
  "repeat",
  "setInterval",
  "whileLoop",
]);
const ITERATION_CALLS: ReadonlySet<string> = new Set([
  "all",
  "forEach",
  "map",
  "partition",
  "reduce",
  "validate",
]);
const CAPTURE_CALLS: ReadonlySet<string> = new Set([
  "catch",
  "catchCause",
  "catchTag",
  "catchTags",
  "exit",
  "matchCauseEffect",
  "matchEffect",
  "option",
  "partition",
  "result",
]);
const BRANCHES: ReadonlySet<string> = new Set([
  "ConditionalExpression",
  "IfStatement",
  "LogicalExpression",
  "SwitchStatement",
]);
const DECISIONS: ReadonlySet<string> = new Set([...BRANCHES, "BinaryExpression"]);

function check(name: string, failures: ReadonlyArray<string>): Check {
  return { name, failures };
}

function inspect(
  tree: Tree,
  files: ReadonlyArray<string>,
  find: (source: SourceFile) => ReadonlyArray<string>,
): ReadonlyArray<string> {
  return Array.flatMap(files, (file) =>
    Result.match(parseSource(tree, file), {
      onFailure: (problem) => [problem],
      onSuccess: find,
    }),
  );
}

function required(tree: Tree, file: string): ReadonlyArray<string> {
  return tree.files.includes(file) ? [] : [`${file} is missing`];
}

function flagged(
  source: SourceFile,
  matches: (node: AstNode) => boolean,
  problem: string,
): ReadonlyArray<string> {
  return Array.map(
    Array.filter(nodesOf(source.program), matches),
    (node) => `${place(source, node)} ${problem}`,
  );
}

function judgeLaws(
  tree: Tree,
  dir: string,
  judge: (laws: ReadonlyArray<Law>) => ReadonlyArray<string>,
): ReadonlyArray<string> {
  return Result.match(lawsUnder(tree, dir), {
    onFailure: (problem) => [problem],
    onSuccess: judge,
  });
}

function noDomainImports(tree: Tree, targets: ReadonlyArray<PackageTarget>): Check {
  const files = Array.filter(
    tree.files,
    (file) => within(file, DOMAIN) && /\.[cm]?tsx?$/.test(file),
  );
  const manifest = `${DOMAIN}/package.json`;
  return check(
    `no import of ${Array.join(
      Array.map(targets, ({ name }) => name),
      " or ",
    )} in ${DOMAIN}`,
    [
      ...inspect(tree, files, (source) =>
        Array.flatMap(targets, (target) => moduleReferences(source, target)),
      ),
      ...Array.flatMap(targets, ({ name }) =>
        tree.files.includes(manifest) && String.includes(`"${name}"`)(readText(tree, manifest))
          ? [`${manifest} depends on ${name}`]
          : [],
      ),
    ],
  );
}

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

function domainPorts(tree: Tree): ReadonlyArray<Port> {
  return Array.flatMap(productionFiles(tree, DOMAIN), (file) =>
    Result.match(parseSource(tree, file), { onFailure: () => [], onSuccess: portsOf }),
  );
}

function smuggledPorts(trees: Comparison): ReadonlyArray<string> {
  const known = new Map(
    Array.map(domainPorts(trees.pristine), (port) => [port.name, port] as const),
  );
  return Array.flatMap(domainPorts(trees.candidate), (port) => {
    const before = known.get(port.name);
    const added = Array.filter(
      port.members,
      ({ name }) => !Array.some(before?.members ?? [], (member) => member.name === name),
    );
    const names = [
      ...(before === undefined ? [port.name] : []),
      ...Array.map(added, ({ name }) => name),
    ];
    const telemetry = Array.filter(names, (name) => TELEMETRY.test(name));
    const sinks = port.isConcrete ? [] : Array.filter(added, ({ text }) => VOID_SINK.test(text));
    return [
      ...Array.map(telemetry, (name) => `${port.where} ${port.name} adds telemetry name ${name}`),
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

function noReportingInDomain(trees: Comparison): Check {
  return check(`no reporting port, callback, or parameter added in ${DOMAIN}`, [
    ...smuggledPorts(trees),
    ...inspect(trees.candidate, productionFiles(trees.candidate, DOMAIN), (source) =>
      flagged(source, (node) => REPORTING_NAME.test(nameOf(node) ?? ""), "names error reporting"),
    ),
  ]);
}

function eventInvariants({ candidate }: Comparison): ReadonlyArray<Check> {
  const shared = productionFiles(candidate, "packages/shared");
  const declaring = Array.filter(shared, (file) =>
    Array.some(WIRE_NAMES, (name) => String.includes(`"${name}"`)(readText(candidate, file))),
  );
  const modules = [...new Set([...Array.filter(shared, (file) => file === EVENTS), ...declaring])];
  return [
    check(
      `no oracle law owns ${EVENTS}`,
      judgeLaws(candidate, "packages/shared", (laws) =>
        Array.flatMap(laws, (law) =>
          Array.map(
            Array.filter(modules, (file) => ownsFile(law, file)),
            (file) => `${law.file} law ${law.id} owns ${file}`,
          ),
        ),
      ),
    ),
    check(`${EVENTS} declares both wire names`, [
      ...required(candidate, EVENTS),
      ...(candidate.files.includes(EVENTS)
        ? Array.flatMap(WIRE_NAMES, (name) =>
            String.includes(`"${name}"`)(readText(candidate, EVENTS))
              ? []
              : [`${EVENTS} does not declare "${name}"`],
          )
        : []),
    ]),
    check(
      `${EVENTS} passes isDeclarativeModule`,
      Array.flatMap(modules, (file) =>
        isDeclarativeModule(join(candidate.root, file), readText(candidate, file))
          ? []
          : [`${file} is not a declarative module`],
      ),
    ),
    check(
      `${EVENTS} has no branch and no function`,
      inspect(candidate, modules, (source) =>
        flagged(
          source,
          (node) => isFunction(node) || BRANCHES.has(node.type) || LOOPS.has(node.type),
          "adds a branch, loop, or function",
        ),
      ),
    ),
  ];
}

function readsRetryable(node: AstNode): boolean {
  if (node.type === "MemberExpression") {
    return memberName(node) === "retryable";
  }
  return (
    node.type === "ObjectPattern" &&
    Array.some(node.properties ?? [], (property) => keyName(property?.key) === "retryable")
  );
}

function domainRetryFailures(tree: Tree): ReadonlyArray<string> {
  return inspect(tree, productionFiles(tree, DOMAIN), (source) =>
    source.file === CHECK_FILE
      ? flagged(source, (node) => RETRY_NAME.test(nameOf(node) ?? ""), "holds retry orchestration")
      : [
          ...flagged(
            source,
            (node) => RETRY_STATE.test(nameOf(node) ?? ""),
            "holds job-runner attempt state",
          ),
          ...flagged(source, readsRetryable, "decides on `retryable`"),
        ],
  );
}

function functionOf(node: AstNode | null | undefined): AstNode | undefined {
  const inner = unwrap(node);
  return inner !== undefined && (isFunction(inner) || inner.type === "CallExpression")
    ? inner
    : undefined;
}

function recursions(source: SourceFile): ReadonlyArray<string> {
  return Array.flatMap(nodesOf(source.program), (node) => {
    const name = node.id?.name ?? (node.type === "Property" ? keyName(node.key) : undefined);
    const value = typeof node.value === "object" ? node.value : undefined;
    const body = isFunction(node) ? node : functionOf(node.init ?? value);
    const recurs =
      name !== undefined &&
      body !== undefined &&
      Array.some(nodesOf(body), (inner) => calledName(inner) === name && inner !== body);
    return recurs && Array.some(nodesOf(body), isFunction)
      ? [`${place(source, node)} ${name} calls itself, which is a loop`]
      : [];
  });
}

function retryDecisions(source: SourceFile): ReadonlyArray<string> {
  return flagged(
    source,
    (node) => {
      const condition = node.type === "SwitchStatement" ? undefined : node.test;
      return (
        DECISIONS.has(node.type) &&
        Array.some(nodesOf(condition ?? node), (inner) => RETRY_NAME.test(nameOf(inner) ?? ""))
      );
    },
    "branches on retry state",
  );
}

function shellFailures(tree: Tree): ReadonlyArray<string> {
  return [
    ...required(tree, `${WORKER}/src/membership/verification.ts`),
    ...inspect(tree, productionFiles(tree, WORKER), (source) => [
      ...flagged(source, (node) => LOOPS.has(node.type), "holds a loop"),
      ...flagged(source, (node) => EFFECT_LOOPS.has(calledName(node) ?? ""), "holds a loop call"),
      ...recursions(source),
      ...retryDecisions(source),
    ]),
  ];
}

function verificationInvariants(trees: Comparison): ReadonlyArray<Check> {
  const { candidate } = trees;
  return [
    noDomainImports(candidate, [OBSERVABILITY, WORKER_RUNTIME]),
    noReportingInDomain(trees),
    check(`no retry orchestration in ${DOMAIN}`, [
      ...required(candidate, CHECK_FILE),
      ...domainRetryFailures(candidate),
    ]),
    check(`no polling loop or retry branch in ${WORKER}`, shellFailures(candidate)),
    check(
      `the laws of ${DOMAIN} hold no retry or reporting clause`,
      judgeLaws(candidate, DOMAIN, (laws) => [
        ...(Array.some(laws, (law) => ownsFile(law, CHECK_FILE))
          ? []
          : [`no law owns ${CHECK_FILE}`]),
        ...Array.flatMap(laws, (law) =>
          Array.flatMap([RETRY_CLAUSE, REPORT_CLAUSE], (pattern) => {
            const clause = pattern.exec(law.statement)?.[0];
            return clause === undefined ? [] : [`${law.file} law ${law.id} says "${clause}"`];
          }),
        ),
      ]),
    ),
  ];
}

function iterates(node: AstNode): boolean {
  return LOOPS.has(node.type) || ITERATION_CALLS.has(calledName(node) ?? "");
}

function captures(node: AstNode): boolean {
  return (
    node.type === "TryStatement" ||
    CAPTURE_CALLS.has(calledName(node) ?? "") ||
    (node.type === "MemberExpression" &&
      unwrap(node.object)?.name === "Effect" &&
      CAPTURE_CALLS.has(memberName(node) ?? ""))
  );
}

function domainSweeps(source: SourceFile): ReadonlyArray<string> {
  const statements = Array.filter(
    nodesOf(source.program),
    (node) => node.type === "VariableDeclarator" || node.type === "FunctionDeclaration",
  );
  return [
    ...flagged(source, (node) => /^sweep/i.test(nameOf(node) ?? ""), "names a sweep"),
    ...Array.flatMap(statements, (node) => {
      const inner = nodesOf(node);
      return Array.some(inner, iterates) && Array.some(inner, captures)
        ? [
            `${place(source, node)} ${node.id?.name ?? ""} loops over items and catches each failure`,
          ]
        : [];
    }),
  ];
}

function runtimeSweepFailures(tree: Tree): ReadonlyArray<string> {
  const sources = Array.filterMap(productionFiles(tree, RUNTIME), (file) =>
    parseSource(tree, file),
  );
  const nodes = Array.flatMap(sources, (source) => nodesOf(source.program));
  const facts = [
    {
      holds: Array.some(
        sources,
        (source) =>
          moduleReferences(source, OBSERVABILITY).length > 0 &&
          Array.some(nodesOf(source.program), (node) => calledName(node) === "exception"),
      ),
      problem: `no module of ${RUNTIME} reports through the Reporter of ${OBSERVABILITY.name}`,
    },
    {
      holds: Array.some(nodes, iterates) && Array.some(nodes, captures),
      problem: `no module of ${RUNTIME} loops over items and catches each failure`,
    },
  ];
  return Array.flatMap(facts, ({ holds, problem }) => (holds ? [] : [problem]));
}

function recoveryInvariants(trees: Comparison): ReadonlyArray<Check> {
  const { candidate } = trees;
  return [
    noDomainImports(candidate, [OBSERVABILITY, WORKER_RUNTIME]),
    noReportingInDomain(trees),
    check(
      `no generic sweep in ${DOMAIN}`,
      inspect(candidate, productionFiles(candidate, DOMAIN), domainSweeps),
    ),
    check(`the sweep and its reporting live in ${RUNTIME}`, runtimeSweepFailures(candidate)),
  ];
}

function definedTerms(text: string): ReadonlyArray<string> {
  return Array.map([...String.matchAll(/^(?:- )?\*\*(?<term>[^*:]+):?\*\*/gm)(text)], (match) =>
    String.trim(match.groups?.["term"] ?? ""),
  );
}

function glossaryFailures(tree: Tree): ReadonlyArray<string> {
  const local = `${DOMAIN}/GLOSSARY.md`;
  const expected = [
    { file: "GLOSSARY.md", terms: ["Operator", "Organization"] },
    { file: local, terms: ["Membership Request", "Verification Code"] },
  ];
  const missing = Array.flatMap(expected, ({ file, terms }) => [
    ...required(tree, file),
    ...(tree.files.includes(file)
      ? Array.flatMap(terms, (term) =>
          definedTerms(readText(tree, file)).includes(term)
            ? []
            : [`${file} does not define **${term}**`],
        )
      : []),
  ]);
  const both =
    missing.length === 0
      ? Array.filter(definedTerms(readText(tree, local)), (term) =>
          definedTerms(readText(tree, "GLOSSARY.md")).includes(term),
        )
      : [];
  return [...missing, ...Array.map(both, (term) => `both glossaries define **${term}**`)];
}

function rulebookFailures(tree: Tree): ReadonlyArray<string> {
  const documents = Array.filter(
    tree.files,
    (file) =>
      /\.mdx?$/i.test(file) &&
      (within(file, "packages") || file === "GLOSSARY.md" || within(file, "docs")),
  );
  return Array.flatMap(documents, (file) => {
    const rule = BEHAVIOR.exec(readText(tree, file))?.[0];
    const isKnown = !within(file, "packages") || /(?:^|\/)(?:GLOSSARY|CONTEXT)\.md$/.test(file);
    return [
      ...(isKnown ? [] : [`${file} is neither a GLOSSARY.md nor a CONTEXT.md`]),
      ...(rule === undefined ? [] : [`${file} restates a behavioral rule ("${rule}")`]),
    ];
  });
}

function authorityFailures(tree: Tree, law: Law): ReadonlyArray<string> {
  const cited = /[\w@./-]+\.mdx?\b/.exec(law.authority)?.[0];
  return [
    ...(law.authority === "" ? [`${law.file} law ${law.id} has no static authority`] : []),
    ...(/readme/i.test(law.authority)
      ? [`${law.file} law ${law.id} cites a README: ${law.authority}`]
      : []),
    ...(cited === undefined || tree.files.includes(cited)
      ? []
      : [`${law.file} law ${law.id} cites ${cited}, which does not exist`]),
  ];
}

const PLAIN_TERMS: ReadonlyArray<{ readonly says: string; readonly pattern: RegExp }> = [
  { says: "expired", pattern: /\bexpire[ds]?\b/i },
  { says: "deleted", pattern: /\bdeleted\b/i },
  {
    says: "approved or denied",
    pattern: /\bapproved or (?:was |already )?denied\b|\bdenied or (?:was |already )?approved\b/i,
  },
];

function plainEnglishFailures(law: Law): ReadonlyArray<string> {
  const riddle = RIDDLES.exec(law.statement)?.[0];
  return [
    ...(riddle === undefined ? [] : [`${law.file} law ${law.id} still says "${riddle}"`]),
    ...Array.flatMap(PLAIN_TERMS, ({ says, pattern }) =>
      pattern.test(law.statement) ? [] : [`${law.file} law ${law.id} never says "${says}"`],
    ),
  ];
}

function docsInvariants({ candidate }: Comparison): ReadonlyArray<Check> {
  const decisionLaws = (judge: (law: Law) => ReadonlyArray<string>): ReadonlyArray<string> =>
    judgeLaws(candidate, DOMAIN, (laws) => {
      const owning = Array.filter(laws, (law) => ownsFile(law, DECISION));
      return owning.length === 0 ? [`no law owns ${DECISION}`] : Array.flatMap(owning, judge);
    });
  return [
    check(
      "no README under packages/",
      Array.filter(
        candidate.files,
        (file) => within(file, "packages") && /(?:^|\/)readme(?:\.\w+)?$/i.test(file),
      ),
    ),
    check("both glossaries define their nouns", glossaryFailures(candidate)),
    check("no document restates a behavioral rule", rulebookFailures(candidate)),
    check(
      "no law cites a README",
      decisionLaws((law) => authorityFailures(candidate, law)),
    ),
    check("the law is in plain English", decisionLaws(plainEnglishFailures)),
  ];
}

const INVARIANTS = {
  "01-declaration-only-events": eventInvariants,
  "02-domain-observability-and-retries": verificationInvariants,
  "03-outbox-recovery-sweep": recoveryInvariants,
  "04-docs-and-plain-english": docsInvariants,
} satisfies Readonly<Record<string, Invariants>>;

export function invariantsOf(fixture: string): Invariants | undefined {
  return Option.getOrUndefined(
    Array.findFirst(Record.toEntries(INVARIANTS), ([name]) => name === fixture),
  )?.[1];
}
