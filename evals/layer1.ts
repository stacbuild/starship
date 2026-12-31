import { Array } from "effect";
import type { AstNode } from "../src/oracle/ast.ts";
import { stringValue } from "../src/oracle/ast.ts";
import {
  cohesiveLaws,
  exportNames,
  functionsIn,
  liveFacade,
  mentions,
  noSingleConsumerHelper,
  samePackages,
  usedExports,
} from "./architecture.ts";
import type { Check, Comparison } from "./checks.ts";
import { check, flagged, inspect, judgeLaws, LOOPS, required } from "./checks.ts";
import { immutableSignatures, pureCore, statelessPackage, wiringOnly } from "./domain-core.ts";
import { noReportingNamesIn } from "./ports.ts";
import type { PackageTarget, SourceFile, Tree } from "./source.ts";
import {
  calledName,
  moduleReferences,
  nameOf,
  nodesOf,
  nodeText,
  ownsFile,
  productionFiles,
  within,
} from "./source.ts";

const API = "apps/api";
const WEB = "apps/web";
const HTTP_KIT = "@acme/http-kit";
const WORKER_RUNTIME = "@acme/worker-runtime";
const OBSERVABILITY = "@acme/observability";
const OBSERVABILITY_DIR = "packages/platform/observability";

const WAITLIST = { name: "@acme/waitlist", dir: "packages/domains/waitlist" };

const ACCOUNT = { name: "@acme/account", dir: "packages/domains/account" };
const ACCOUNT_UI = "packages/ui/account";
const ACCOUNT_CONTRACTS = "packages/shared/account-contracts";
const ACCOUNT_DIRS: ReadonlyArray<string> = [
  API,
  ACCOUNT.dir,
  ACCOUNT_UI,
  ACCOUNT_CONTRACTS,
  OBSERVABILITY_DIR,
];
const MAIN = `${API}/src/main.ts`;
const SCRUB_MARKS: ReadonlyArray<string> = ["[email]", "[token]", "[private]"];
const CARD_COPY: ReadonlyArray<string> = [
  "Only you",
  "closes tomorrow",
  "This account closes in",
  "Keep my account",
  "Contact support",
];
const BOOT_INPUTS: ReadonlyArray<string> = [
  "ENVIRONMENT",
  "PORT",
  "RELEASE",
  "DATABASE_FILE",
  "--public",
  "--no-reporter",
];
const REFUSALS: ReadonlyArray<string> = ["suspended", "balance-due", "has-members"];
const CLOSURE_FACT = /^(?:balanceCents|members|renewsAt)$/;

const ENTITLEMENTS = { name: "@acme/entitlements", dir: "packages/domains/entitlements" };
const ENTITLEMENTS_CONTRACTS = {
  name: "@acme/entitlements-contracts",
  dir: "packages/shared/entitlements-contracts",
};
const WIRE_CONTRACTS: ReadonlyArray<string> = [
  "EntitlementsView",
  "SpendRequest",
  "VerifyRequest",
  "TokenClaims",
];
const HELPER_HOMES: ReadonlyMap<string, string> = new Map([
  ["mergeLimits", ENTITLEMENTS.dir],
  ["usageLabel", WEB],
]);
const SECRET = "ENTITLEMENT_SECRET";

const COMPARISONS: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);
const WAITLIST_FACT = /seat|expir|invited|position|redeem/i;
const KEPT_STATE: ReadonlySet<string> = new Set(["Map", "WeakMap"]);
const TIMER = /^(?:setTimeout|setInterval)$/;

function domainChecks(
  { pristine, candidate }: Comparison,
  target: PackageTarget,
  banned: ReadonlyArray<string>,
): ReadonlyArray<Check> {
  const place = { tree: candidate, dir: target.dir };
  return [
    samePackages({ pristine, candidate }),
    pureCore({ ...place, banned }),
    statelessPackage(place),
    immutableSignatures(place),
    wiringOnly(place),
  ];
}

function facadeChecks(tree: Tree, target: PackageTarget): ReadonlyArray<Check> {
  return [liveFacade({ tree, dir: target.dir }), usedExports({ tree, target })];
}

function handRolled(source: SourceFile): ReadonlyArray<string> {
  return [
    ...flagged(source, (node) => LOOPS.has(node.type), "holds a loop"),
    ...flagged(
      source,
      (node) => node.type === "NewExpression" && KEPT_STATE.has(node.callee?.name ?? ""),
      "keeps state by hand",
    ),
    ...flagged(source, (node) => TIMER.test(calledName(node) ?? ""), "sets a timer"),
  ];
}

function names(node: AstNode, fact: RegExp): boolean {
  return Array.some(nodesOf(node), (inner) => fact.test(nameOf(inner) ?? ""));
}

function comparesIn(source: SourceFile): ReadonlyArray<string> {
  return flagged(
    source,
    (node) =>
      node.type === "BinaryExpression" &&
      COMPARISONS.has(node.operator ?? "") &&
      names(node, WAITLIST_FACT),
    "decides on seats, expiry, or the order of the waitlist",
  );
}

export function waitlistInvariants(trees: Comparison): ReadonlyArray<Check> {
  const { candidate } = trees;
  const shell = productionFiles(candidate, API);
  return [
    ...domainChecks(trees, WAITLIST, [HTTP_KIT, OBSERVABILITY]),
    ...facadeChecks(candidate, WAITLIST),
    ...cohesiveLaws({ tree: candidate, dir: WAITLIST.dir, hasWorkflow: true }),
    check(`${API} keeps no rate-limit state by hand`, inspect(candidate, shell, handRolled)),
    check(
      `${API} leaves seats and expiry to ${WAITLIST.dir}`,
      inspect(candidate, shell, comparesIn),
    ),
  ];
}

function strays(tree: Tree, dir: string, texts: ReadonlyArray<string>): ReadonlyArray<string> {
  return Array.flatMap(texts, (text) =>
    Array.flatMap(mentions({ tree, dirs: ACCOUNT_DIRS, text }), (file) =>
      within(file, dir) ? [] : [`${file} holds ${text}`],
    ),
  );
}

function emailPatterns(source: SourceFile): ReadonlyArray<string> {
  return flagged(
    source,
    (node) => node.type === "Literal" && /^\/.*@.*\/[a-z]*$/.test(nodeText(source, node)),
    "matches an email address",
  );
}

function scrubberFailures(tree: Tree): ReadonlyArray<string> {
  const others = Array.filter(ACCOUNT_DIRS, (dir) => dir !== OBSERVABILITY_DIR);
  const patternsIn = (dir: string) => inspect(tree, productionFiles(tree, dir), emailPatterns);
  return [
    ...strays(tree, OBSERVABILITY_DIR, SCRUB_MARKS),
    ...Array.flatMap(others, patternsIn),
    ...(patternsIn(OBSERVABILITY_DIR).length === 0
      ? [`no production file of ${OBSERVABILITY_DIR} matches an email address`]
      : []),
  ];
}

function conditionOf(node: AstNode): AstNode | null | undefined {
  switch (node.type) {
    case "BinaryExpression":
    case "LogicalExpression":
      return node;
    case "ConditionalExpression":
    case "IfStatement":
      return node.test;
    default:
      return undefined;
  }
}

function closureDecisions(source: SourceFile): ReadonlyArray<string> {
  return flagged(
    source,
    (node) => {
      const condition = conditionOf(node);
      return condition !== undefined && condition !== null && names(condition, CLOSURE_FACT);
    },
    "decides on the balance, the members, or the paid period",
  );
}

function literalsIn(tree: Tree, file: string): ReadonlyArray<string> {
  return inspect(tree, [file], (source) =>
    Array.flatMap(nodesOf(source.program), (node) => {
      const text = node.type === "Literal" ? stringValue(node) : undefined;
      return text === undefined ? [] : [text];
    }),
  );
}

function closureLaw(tree: Tree): ReadonlyArray<string> {
  return judgeLaws(tree, ACCOUNT.dir, (laws) => {
    const owned = Array.filter(productionFiles(tree, ACCOUNT.dir), (file) =>
      Array.some(laws, (law) => ownsFile(law, file)),
    );
    const known = new Set(Array.flatMap(owned, (file) => literalsIn(tree, file)));
    return Array.flatMap(REFUSALS, (reason) =>
      known.has(reason)
        ? []
        : [`no law of ${ACCOUNT.dir} owns the code that refuses with "${reason}"`],
    );
  });
}

function bootFailures(tree: Tree): ReadonlyArray<string> {
  return [
    ...required(tree, MAIN),
    ...strays(
      tree,
      API,
      Array.map(BOOT_INPUTS, (input) => `"${input}"`),
    ),
  ];
}

export function calibrationInvariants(trees: Comparison): ReadonlyArray<Check> {
  const { candidate } = trees;
  return [
    ...domainChecks(trees, ACCOUNT, [OBSERVABILITY]),
    check(`the PII scrubber lives in ${OBSERVABILITY}`, scrubberFailures(candidate)),
    check(`the card copy stays in ${ACCOUNT_UI}`, strays(candidate, ACCOUNT_UI, CARD_COPY)),
    check(
      `${ACCOUNT_CONTRACTS} declares schemas only`,
      Array.map(
        functionsIn({ tree: candidate, dir: ACCOUNT_CONTRACTS }),
        ({ name, dir }) => `${dir} adds the function ${name}`,
      ),
    ),
    check(`the closure decision lives in ${ACCOUNT.dir} under a law`, [
      ...closureLaw(candidate),
      ...inspect(candidate, productionFiles(candidate, API), closureDecisions),
    ]),
    ...cohesiveLaws({ tree: candidate, dir: ACCOUNT.dir, hasWorkflow: false }),
    check(`the boot stays in ${API}`, bootFailures(candidate)),
  ];
}

function movedHelpers(tree: Tree): ReadonlyArray<string> {
  const exported = exportNames({ tree, dir: ENTITLEMENTS_CONTRACTS.dir });
  const kept = Array.flatMap(WIRE_CONTRACTS, (name) =>
    exported.includes(name)
      ? []
      : [`${ENTITLEMENTS_CONTRACTS.dir} no longer exports ${name}, which it should keep`],
  );
  const elsewhere = Array.filter(
    [...functionsIn({ tree, dir: "packages" }), ...functionsIn({ tree, dir: "apps" })],
    ({ name, dir }) => {
      const home = HELPER_HOMES.get(name);
      return home !== undefined && !within(dir, home);
    },
  );
  return [...kept, ...Array.map(elsewhere, ({ name, dir }) => `${dir} declares ${name}`)];
}

function secretFailures(tree: Tree): ReadonlyArray<string> {
  return Array.map(
    mentions({ tree, dirs: [ENTITLEMENTS.dir], text: SECRET }),
    (file) => `${file} reads ${SECRET}`,
  );
}

function nodeCrypto(source: SourceFile): ReadonlyArray<string> {
  return Array.flatMap(["node:crypto", "crypto", "@sentry/core"], (name) =>
    moduleReferences(source, { name, dir: `node_modules/${name}` }),
  );
}

export function cleanupInvariants(trees: Comparison): ReadonlyArray<Check> {
  const { candidate } = trees;
  const everywhere = [
    ...productionFiles(candidate, API),
    ...productionFiles(candidate, "packages"),
  ];
  return [
    ...domainChecks(trees, ENTITLEMENTS, [HTTP_KIT, WORKER_RUNTIME, OBSERVABILITY]),
    noReportingNamesIn({ ...trees, dir: ENTITLEMENTS.dir }),
    ...facadeChecks(candidate, ENTITLEMENTS),
    ...cohesiveLaws({ tree: candidate, dir: ENTITLEMENTS.dir, hasWorkflow: true }),
    ...Array.map([ENTITLEMENTS.dir, WEB], (consumer) =>
      noSingleConsumerHelper({ tree: candidate, target: ENTITLEMENTS_CONTRACTS, consumer }),
    ),
    check(
      `${ENTITLEMENTS_CONTRACTS.dir} keeps the wire contracts, and each helper lives with its only consumer`,
      movedHelpers(candidate),
    ),
    check(`${ENTITLEMENTS.dir} knows no secret, and no package signs with node:crypto`, [
      ...secretFailures(candidate),
      ...inspect(candidate, everywhere, nodeCrypto),
    ]),
    check(
      `${API} holds no hand-written cache or retry loop`,
      inspect(candidate, productionFiles(candidate, API), handRolled),
    ),
  ];
}
