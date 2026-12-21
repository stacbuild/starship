import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Option, Schema } from "effect";
import { evaluateTestPlacement, StarshipKind } from "../core/index.ts";
import type { AstNode } from "./ast.ts";
import {
  bare,
  isAstNode,
  isValueWrapper,
  keyName,
  list,
  memberName,
  propertyName,
  single,
  stringValue,
  unwrap,
  walk,
} from "./ast.ts";
import {
  isOracleFile,
  isSourceFile,
  isTestFile,
  isTestkitFile,
  isTestSupportFile,
} from "./files.ts";
import { oracleMessage } from "./meta.ts";
import type { SymbolicValue } from "./scope.ts";
import type { StaticLookup } from "./static-text.ts";
import { findStaticProperty, normalizeLawText, staticText } from "./static-text.ts";
import {
  FAST_CHECK_MODULE,
  FUNCTION_TYPES,
  ORACLE_MODULE,
  bindPattern,
  declarationOf,
  globalOf,
  initializerOf,
  isValue,
  moduleOf,
  valueOf,
} from "./scope.ts";

export type { AstNode } from "./ast.ts";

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

const FACADE_PACKAGE = "@stacbuild/starship";

const FACADE_DIR = "src/oracle/";

const DIRECT_IMPORT = /^(?:@tanstack\/oracles|fast-check|@fast-check\/vitest|vitest)(?:\/.*)?$/;

const TEST_RUNNERS: ReadonlySet<string> = new Set([
  "vitest",
  "bun:test",
  "node:test",
  "@jest/globals",
  "@fast-check/vitest",
]);

export const DEFAULT_TEST_HARNESSES: ReadonlyArray<string> = ["@effect/vitest"];

const DEFAULT_HARNESSES: ReadonlySet<string> = new Set(DEFAULT_TEST_HARNESSES);

const HarnessOptions = Schema.Struct({
  harnesses: Schema.optionalKey(Schema.Array(Schema.String)),
});

const decodeHarnessOptions = Schema.decodeUnknownOption(HarnessOptions);

const HARNESSES_SCHEMA = { type: "array", items: { type: "string" } };

function harnessesOf(options: ReadonlyArray<unknown> | undefined): ReadonlySet<string> {
  const harnesses = Option.getOrUndefined(decodeHarnessOptions(options?.[0]))?.harnesses;
  return harnesses === undefined ? DEFAULT_HARNESSES : new Set(harnesses);
}

const UNIT_REGISTRARS: ReadonlySet<string> = new Set(["it", "test"]);

const SUITE_REGISTRARS: ReadonlySet<string> = new Set(["it", "test", "describe"]);

const REGISTRAR_MODIFIERS: ReadonlySet<string> = new Set([
  "skip",
  "only",
  "each",
  "for",
  "concurrent",
  "sequential",
  "fails",
  "failing",
  "extend",
  "effect",
  "scoped",
  "live",
  "todo",
  "skipIf",
  "runIf",
  "if",
  "todoIf",
  "prop",
]);

const RAW_CAMPAIGNS: ReadonlySet<string> = new Set(["assert", "check"]);

const INVOKERS: ReadonlySet<string> = new Set(["call", "apply"]);

const LEGACY_CAMPAIGN_APIS: ReadonlySet<string> = new Set([
  "createOracleReach",
  "runOracleCampaign",
]);

const SEEDED_FAST_CHECK: ReadonlySet<string> = new Set(["sample", "statistics", "assert", "check"]);

const PURE_PARTS: ReadonlySet<string> = new Set(["model", "check", "reached", "predict"]);

const AMBIENT_GLOBALS: ReadonlySet<string> = new Set([
  "Date.now",
  "Math.random",
  "performance.now",
  "crypto.randomUUID",
  "crypto.getRandomValues",
  "process.hrtime",
  "process.hrtime.bigint",
  "process.uptime",
]);

const AMBIENT_CRYPTO: ReadonlySet<string> = new Set([
  "randomUUID",
  "randomBytes",
  "randomInt",
  "getRandomValues",
  "randomFill",
  "randomFillSync",
]);

const SCHEDULERS: ReadonlySet<string> = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
]);

const REPLAY_SETTINGS: ReadonlySet<string> = new Set([
  "SEED",
  "PATH",
  "PROPERTY",
  "UNIT",
  "RUNS_MULTIPLIER",
  "CALIBRATION",
  "REPLAY_WITNESS",
  "REPLAY_WITNESS_MODE",
]);

const DEFAULT_ENV_PREFIX = "ORACLE";

const ReplayOptions = Schema.Struct({ envPrefix: Schema.optionalKey(Schema.String) });

const decodeReplayOptions = Schema.decodeUnknownOption(ReplayOptions);

const PROBE_NAME = /^[a-z][a-z0-9-]*#[a-zA-Z][a-zA-Z0-9.-]*$/;

const PROBE_HOOK = "__oracleProbe";

const PROBE_FORM =
  "`const probing = typeof process === 'undefined' ? false : process.env.NODE_ENV !== 'production'` alone, before the probe, in a block of the same function, then `probing && globalThis.__oracleProbe?.('package#name', condition)` as its own statement";

const FORBIDDEN_CONDITION: ReadonlySet<string> = new Set([
  "AssignmentExpression",
  "UpdateExpression",
  "NewExpression",
  "AwaitExpression",
  "YieldExpression",
  "FunctionExpression",
  "ClassExpression",
]);

const MAX_FOLLOW = 12;

function rootIdentifier(node: AstNode | null | undefined): string | undefined {
  let current = unwrap(node);
  while (current !== undefined) {
    if (current.type === "Identifier") {
      return current.name;
    }
    if (current.type === "MemberExpression") {
      current = unwrap(current.object);
    } else if (current.type === "CallExpression") {
      current = unwrap(current.callee);
    } else {
      return undefined;
    }
  }
  return undefined;
}

function isReference(node: AstNode): boolean {
  const parent = node.parent ?? undefined;
  if (parent === undefined) {
    return true;
  }
  if (parent.type === "MemberExpression" && parent.property === node) {
    return parent.computed === true;
  }
  if ((parent.type === "Property" || parent.type === "MethodDefinition") && parent.key === node) {
    return parent.computed === true;
  }
  return true;
}

type PackageInfo = {
  readonly dir: string;
  readonly name?: string;
};

const packageCache = new Map<string, PackageInfo | undefined>();

const PackageJson = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
});

const decodePackageJson = Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson));

function readPackage(dir: string): PackageInfo | undefined {
  const path = join(dir, "package.json");
  if (!existsSync(path)) {
    return undefined;
  }
  const manifest = Option.getOrUndefined(decodePackageJson(readFileSync(path, "utf8")));
  const name = manifest?.name;
  if (name === undefined || name.length === 0) {
    return undefined;
  }
  return { dir, name };
}

export function nearestPackage(filename: string): PackageInfo | undefined {
  let dir = dirname(resolve(filename));
  const visited: Array<string> = [];
  while (true) {
    if (packageCache.has(dir)) {
      const cached = packageCache.get(dir);
      for (const seen of visited) {
        packageCache.set(seen, cached);
      }
      return cached;
    }
    visited.push(dir);
    const found = readPackage(dir);
    const parent = dirname(dir);
    if (found !== undefined || parent === dir) {
      for (const seen of visited) {
        packageCache.set(seen, found);
      }
      return found;
    }
    dir = parent;
  }
}

function insideFacade(filename: string): boolean {
  const owner = nearestPackage(filename);
  return (
    owner?.name === FACADE_PACKAGE &&
    relative(owner.dir, resolve(filename)).replaceAll("\\", "/").startsWith(FACADE_DIR)
  );
}

export function clearOraclePluginCaches(): void {
  packageCache.clear();
}

function findRepoRoot(filename: string): string {
  let dir = dirname(resolve(filename));
  while (true) {
    if (existsSync(join(dir, ".git"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return dirname(resolve(filename));
    }
    dir = parent;
  }
}

function inOracleFile(context: RuleContext): boolean {
  return isOracleFile(basename(context.filename));
}

type Registration = {
  readonly name: string;
  readonly modifiers: ReadonlyArray<string>;
};

function registrationOf(
  value: SymbolicValue | undefined,
  names: ReadonlySet<string>,
  harnesses: ReadonlySet<string>,
): Registration | undefined {
  if (value === undefined) {
    return undefined;
  }
  const source = moduleOf(value);
  const global = globalOf(value);
  let name: string | undefined;
  let modifiers: ReadonlyArray<string>;
  if (source !== undefined) {
    if (!TEST_RUNNERS.has(source) && !harnesses.has(source)) {
      return undefined;
    }
    [name, ...modifiers] = value.path;
  } else if (global !== undefined) {
    name = global;
    modifiers = value.path;
  } else {
    return undefined;
  }
  if (
    name === undefined ||
    !names.has(name) ||
    !modifiers.every((modifier) => REGISTRAR_MODIFIERS.has(modifier))
  ) {
    return undefined;
  }
  return { name, modifiers };
}

function registrationCall(
  node: AstNode,
  names: ReadonlySet<string>,
  harnesses: ReadonlySet<string>,
): Registration | undefined {
  if (node.type !== "CallExpression") {
    return undefined;
  }
  const callee = unwrap(node.callee);
  if (callee === undefined || callee.type === "CallExpression") {
    return undefined;
  }
  return registrationOf(valueOf(callee), names, harnesses);
}

type ModuleReference = {
  readonly node: AstNode;
  readonly specifier: string;
  readonly typeOnly: boolean;
};

function isRequire(callee: AstNode | null | undefined): boolean {
  const value = valueOf(callee);
  return isValue(value, "global:require") || isValue(value, "global:module", "require");
}

function hasValueSpecifier(node: AstNode, kindField: "importKind" | "exportKind"): boolean {
  const specifiers = (node.specifiers ?? []).filter(isAstNode);
  return specifiers.length === 0 || specifiers.some((specifier) => specifier[kindField] !== "type");
}

function moduleReference(node: AstNode): ModuleReference | undefined {
  const at = (
    source: AstNode | null | undefined,
    typeOnly: boolean,
  ): ModuleReference | undefined => {
    const specifier = stringValue(source);
    return specifier === undefined ? undefined : { node, specifier, typeOnly };
  };
  switch (node.type) {
    case "ImportDeclaration":
      return at(node.source, node.importKind === "type" || !hasValueSpecifier(node, "importKind"));
    case "ExportAllDeclaration":
      return at(node.source, node.exportKind === "type");
    case "ExportNamedDeclaration":
      return at(node.source, node.exportKind === "type" || !hasValueSpecifier(node, "exportKind"));
    case "ImportExpression":
      return at(node.source, false);
    case "TSExternalModuleReference":
      return at(node.expression, node.parent?.importKind === "type");
    case "TSImportType":
      return at(single(node.source) ?? node.argument?.literal ?? node.argument, true);
    case "CallExpression":
      return isRequire(node.callee) ? at(node.arguments?.[0], false) : undefined;
    default:
      return undefined;
  }
}

const MODULE_LISTENERS: ReadonlyArray<string> = [
  "ImportDeclaration",
  "ExportAllDeclaration",
  "ExportNamedDeclaration",
  "ImportExpression",
  "TSExternalModuleReference",
  "TSImportType",
  "CallExpression",
];

const noDirectTanstack: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Import the oracle runtime, fast-check, and Vitest through @stacbuild/starship/oracle, never @tanstack/oracles, fast-check, @fast-check/vitest, or vitest directly.",
    },
    schema: [],
  },
  create(context) {
    if (insideFacade(context.filename)) {
      return {};
    }
    const check = (node: AstNode): void => {
      const reference = moduleReference(node);
      if (reference !== undefined && DIRECT_IMPORT.test(reference.specifier)) {
        context.report({
          node: reference.node,
          message: oracleMessage(
            `Import "${reference.specifier}" through @stacbuild/starship/oracle instead: it re-exports the oracle runtime (oracleProperty, differs, pass, violation, configureOracles, scheduleFrom, useOracleClock, and the rest) and fast-check as \`fc\`, and \`starship oracle\` runs Vitest for the package, so one package pins the versions the gap check and the lint rules expect.`,
            "oracle/no-direct-tanstack",
          ),
        });
      }
    };
    return Object.fromEntries(MODULE_LISTENERS.map((type) => [type, check]));
  },
};

const noUnitTest: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "In oracle files, register tests only through oracleProperty; it/test registrations from a test runner, a configured test harness, or the global scope are unit tests (ORC-016).",
    },
    schema: [
      {
        type: "object",
        properties: { harnesses: HARNESSES_SCHEMA },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    if (!inOracleFile(context)) {
      return {};
    }
    const harnesses = harnessesOf(context.options);
    return {
      CallExpression(node) {
        const found = registrationCall(node, UNIT_REGISTRARS, harnesses);
        if (found === undefined || found.modifiers.includes("todo")) {
          return;
        }
        const label = rootIdentifier(node.callee) ?? found.name;
        context.report({
          node,
          message: oracleMessage(
            `\`${label}\` registers a unit test in an oracle file. An oracle file registers its tests only through oracleProperty (ORC-016): turn the example into a constructed or fixed history of an oracleProperty, or move it out of the *.oracle.test.ts file.`,
            "oracle/no-unit-test",
          ),
        });
      },
    };
  },
};

function isRawCampaign(value: SymbolicValue | undefined): string | undefined {
  if (value?.root !== FAST_CHECK_MODULE || value.path.length !== 1) {
    return undefined;
  }
  const [name] = value.path;
  return name !== undefined && RAW_CAMPAIGNS.has(name) ? name : undefined;
}

function isLegacyCampaign(value: SymbolicValue | undefined): string | undefined {
  if (value?.root !== ORACLE_MODULE || value.path.length !== 1) {
    return undefined;
  }
  const [name] = value.path;
  return name !== undefined && LEGACY_CAMPAIGN_APIS.has(name) ? name : undefined;
}

function invokedTarget(callee: AstNode): AstNode | undefined {
  if (callee.type === "MemberExpression" && INVOKERS.has(memberName(callee) ?? "")) {
    return unwrap(callee.object);
  }
  if (callee.type === "CallExpression") {
    const inner = unwrap(callee.callee);
    return inner?.type === "MemberExpression" && memberName(inner) === "bind"
      ? unwrap(inner.object)
      : undefined;
  }
  return callee;
}

function isPropOwner(value: SymbolicValue | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  return (
    value.root === FAST_CHECK_MODULE ||
    moduleOf(value) === "@fast-check/vitest" ||
    registrationOf(value, UNIT_REGISTRARS, DEFAULT_HARNESSES) !== undefined
  );
}

const oraclePropertyOnly: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "In oracle files, ban raw fast-check campaigns (fc.assert, fc.check, .prop) and legacy campaign APIs; oracleProperty runs every campaign.",
    },
    schema: [],
  },
  create(context) {
    if (!inOracleFile(context)) {
      return {};
    }
    const raw = (node: AstNode, what: string): void => {
      context.report({
        node,
        message: oracleMessage(
          `${what} is a raw campaign in an oracle file. It skips oracleProperty's fixed and random campaigns, replay, reach, and calibration (ORC-007): state the law as an oracleProperty instead.`,
          "oracle/oracle-property-only",
        ),
      });
    };
    const legacy = (node: AstNode, name: string): void => {
      context.report({
        node,
        message: oracleMessage(
          `\`${name}\` is a retired campaign API: oracleProperty is the only campaign API, with reach from constructed histories (ORC-015).`,
          "oracle/oracle-property-only",
        ),
      });
    };
    return {
      ImportSpecifier(node) {
        const imported = keyName(node.imported);
        if (imported !== undefined && LEGACY_CAMPAIGN_APIS.has(imported)) {
          legacy(node, imported);
        }
      },
      CallExpression(node) {
        const callee = unwrap(node.callee);
        const target = callee === undefined ? undefined : invokedTarget(callee);
        if (target === undefined) {
          return;
        }
        const value = valueOf(target);
        const campaign = isRawCampaign(value);
        if (campaign !== undefined) {
          raw(
            node,
            target.type === "Identifier"
              ? `\`${target.name ?? campaign}\` from fast-check`
              : `\`fc.${campaign}\``,
          );
          return;
        }
        const retired = isLegacyCampaign(value);
        if (
          retired !== undefined &&
          !(target.type === "Identifier" && declarationOf(target)?.kind === "import")
        ) {
          legacy(node, retired);
          return;
        }
        if (target.type === "MemberExpression" && memberName(target) === "prop") {
          if (isPropOwner(valueOf(target.object))) {
            raw(node, `\`${rootIdentifier(target.object) ?? "test"}.prop\``);
          }
        }
      },
    };
  },
};

function ambientValue(value: SymbolicValue | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const global = globalOf(value);
  if (global !== undefined) {
    if (value.path.length === 0) {
      if (SCHEDULERS.has(global)) {
        return `${global}()`;
      }
      return global === "Date" ? "Date()" : undefined;
    }
    const key = [global, ...value.path].join(".");
    return AMBIENT_GLOBALS.has(key) ? `${key}()` : undefined;
  }
  if (moduleOf(value) === "node:crypto") {
    const key = value.path.join(".");
    return AMBIENT_CRYPTO.has(key) ? `crypto.${key}()` : undefined;
  }
  return undefined;
}

function ambientCall(node: AstNode): string | undefined {
  if (node.type === "NewExpression") {
    const value = valueOf(node.callee);
    return isValue(value, "global:Date") && (node.arguments?.length ?? 0) === 0
      ? "new Date()"
      : undefined;
  }
  if (node.type !== "CallExpression") {
    return undefined;
  }
  return ambientValue(valueOf(node.callee));
}

function isFunctionNode(node: AstNode | undefined): node is AstNode {
  return node !== undefined && FUNCTION_TYPES.has(node.type);
}

function isOraclePropertyCall(node: AstNode): boolean {
  return isValue(valueOf(node.callee), ORACLE_MODULE, "oracleProperty");
}

type Impurity = {
  readonly node: AstNode;
  readonly what: string;
  readonly via?: string;
};

type Scan = {
  readonly found: ReadonlyArray<Impurity>;
  readonly settled: boolean;
};

type HelperResult = {
  readonly what: string | undefined;
  readonly settled: boolean;
};

const purePart: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "The model, check, reached, and predict of oracleProperty, and the same-file helpers they call, must not read ambient time, randomness, or scheduling.",
    },
    schema: [],
  },
  create(context) {
    if (!inOracleFile(context)) {
      return {};
    }
    const reported = new Set<AstNode>();
    const helperCache = new Map<AstNode, string | undefined>();
    const scan = (fn: AstNode, visiting: Set<AstNode>): Scan => {
      const found: Array<Impurity> = [];
      let settled = true;
      const start = single(fn.body);
      if (start === undefined) {
        return { found, settled };
      }
      walk(start, (node) => {
        const what = ambientCall(node);
        if (what !== undefined) {
          found.push({ node, what });
          return true;
        }
        if (node.type === "CallExpression") {
          const helper = initializerOf(node.callee);
          if (isFunctionNode(helper) && helper !== fn) {
            const inner = helperImpurity(helper, visiting);
            settled &&= inner.settled;
            if (inner.what !== undefined) {
              const name = rootIdentifier(node.callee) ?? "a helper";
              found.push({ node, what: `${name}()`, via: inner.what });
            }
          }
        }
        return true;
      });
      return { found, settled };
    };
    const helperImpurity = (fn: AstNode, visiting: Set<AstNode>): HelperResult => {
      if (helperCache.has(fn)) {
        return { what: helperCache.get(fn), settled: true };
      }
      if (visiting.has(fn)) {
        return { what: undefined, settled: false };
      }
      visiting.add(fn);
      const result = scan(fn, visiting);
      visiting.delete(fn);
      const first = result.found[0];
      const what = first === undefined ? undefined : (first.via ?? first.what);
      const settled = what !== undefined || result.settled;
      if (settled) {
        helperCache.set(fn, what);
      }
      return { what, settled };
    };
    const report = (node: AstNode, part: string, what: string, via: string | undefined): void => {
      if (reported.has(node)) {
        return;
      }
      reported.add(node);
      const reach = via === undefined ? "" : `, which reaches \`${via}\``;
      context.report({
        node,
        message: oracleMessage(
          `The \`${part}\` of an oracleProperty must be a pure function of the plan and the trace, but it calls \`${what}\`${reach}. Ambient time, randomness, and scheduling make the expected answer unreplayable: derive the value from the history, or record it as an observation in the driver.`,
          "oracle/pure-model",
        ),
      });
    };
    return {
      CallExpression(node) {
        if (!isOraclePropertyCall(node)) {
          return;
        }
        const options = initializerOf(node.arguments?.[0]);
        if (options?.type !== "ObjectExpression") {
          return;
        }
        for (const property of options.properties ?? []) {
          const part = property?.type === "Property" ? propertyName(property) : undefined;
          if (property === null || part === undefined || !PURE_PARTS.has(part)) {
            continue;
          }
          const value = single(property.value);
          const fn = initializerOf(value);
          if (!isFunctionNode(fn)) {
            const ambient = ambientValue(valueOf(value));
            if (ambient !== undefined && value !== undefined) {
              report(value, part, ambient, undefined);
            }
            continue;
          }
          for (const impurity of scan(fn, new Set([fn])).found) {
            report(impurity.node, part, impurity.what, impurity.via);
          }
        }
      },
    };
  },
};

function isNumericLiteral(node: AstNode | null | undefined): boolean {
  const inner = initializerOf(node);
  if (inner?.type === "Literal") {
    return typeof inner.value === "number";
  }
  const argument = unwrap(inner?.argument);
  return (
    inner?.type === "UnaryExpression" &&
    (inner.operator === "-" || inner.operator === "+") &&
    argument?.type === "Literal" &&
    typeof argument.value === "number"
  );
}

function isProcessEnv(node: AstNode | null | undefined): boolean {
  return isValue(valueOf(node), "global:process", "env");
}

function readsAmbient(
  node: AstNode | null | undefined,
  seen: Set<AstNode> = new Set(),
): string | undefined {
  const start = unwrap(node);
  if (start === undefined || seen.has(start) || seen.size > MAX_FOLLOW) {
    return undefined;
  }
  seen.add(start);
  let found: string | undefined;
  walk(start, (child) => {
    if (found !== undefined) {
      return false;
    }
    found = ambientCall(child) ?? (isProcessEnv(child) ? "process.env" : undefined);
    if (found === undefined && child.type === "Identifier" && isReference(child)) {
      const declaration = declarationOf(child);
      if (declaration?.kind === "variable") {
        found = readsAmbient(declaration.node.init, seen);
      }
    }
    return found === undefined;
  });
  return found;
}

function seededOptionsCall(value: SymbolicValue | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  if (value.root === FAST_CHECK_MODULE) {
    const [name] = value.path;
    return value.path.length === 1 && name !== undefined && SEEDED_FAST_CHECK.has(name);
  }
  return moduleOf(value) === "@fast-check/vitest" && value.path.at(-1) === "prop";
}

const replayableSeed: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "In oracle files, keep every seed replayable: no ambient or hardcoded fast-check seeds, no global fast-check configuration, and no direct use of the replay environment variables.",
    },
    schema: [
      {
        type: "object",
        properties: { envPrefix: { type: "string" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    if (!inOracleFile(context)) {
      return {};
    }
    const prefix =
      Option.getOrUndefined(decodeReplayOptions(context.options?.[0]))?.envPrefix ??
      DEFAULT_ENV_PREFIX;
    const isReplayVariable = (name: string): boolean =>
      name.startsWith(`${prefix}_`) && REPLAY_SETTINGS.has(name.slice(prefix.length + 1));
    const reported = new Set<AstNode>();
    const report = (node: AstNode, detail: string): void => {
      if (reported.has(node)) {
        return;
      }
      reported.add(node);
      context.report({
        node,
        message: oracleMessage(
          `${detail} A seed an oracle file sets for itself bypasses the replay variables (${prefix}_SEED, ${prefix}_PATH, ${prefix}_PROPERTY): declare fixed seeds in \`fixedSeeds\` or with \`oracleFixedSeed(<number>)\`, and replay a failure through the printed replay line.`,
          "oracle/replayable-seed",
        ),
      });
    };
    const replayVariable = (node: AstNode, variable: string): void => {
      report(
        node,
        `\`process.env.${variable}\` is a replay variable: the framework reads it, and the gap check sets it.`,
      );
    };
    return {
      Property(node) {
        if (node.parent?.type !== "ObjectExpression") {
          return;
        }
        const name = propertyName(node);
        const value = single(node.value);
        if (name === "seed") {
          const ambient = readsAmbient(value);
          if (ambient !== undefined) {
            report(node, `This seed reads \`${ambient}\`, so no run can be replayed.`);
          }
        }
        if (name === "fixedSeeds") {
          const seeds = initializerOf(value);
          for (const element of seeds?.type === "ArrayExpression" ? (seeds.elements ?? []) : []) {
            const ambient = readsAmbient(element);
            if (element !== null && ambient !== undefined) {
              report(element, `This fixed seed reads \`${ambient}\`, so it is not fixed.`);
            }
          }
        }
      },
      CallExpression(node) {
        const value = valueOf(node.callee);
        if (isValue(value, FAST_CHECK_MODULE, "configureGlobal")) {
          report(node, "`fc.configureGlobal` overrides the seed and run budget of every campaign.");
          return;
        }
        if (seededOptionsCall(value)) {
          for (const argument of node.arguments ?? []) {
            const options = initializerOf(argument);
            if (options?.type !== "ObjectExpression") {
              continue;
            }
            for (const property of options.properties ?? []) {
              if (
                property?.type === "Property" &&
                propertyName(property) === "seed" &&
                isNumericLiteral(single(property.value))
              ) {
                report(
                  property,
                  "This hardcoded fast-check seed pins one campaign outside oracleProperty.",
                );
              }
            }
          }
          return;
        }
        if (
          isValue(value, ORACLE_MODULE, "oracleFixedSeed") ||
          isValue(value, "global:oracleFixedSeed")
        ) {
          const ambient = readsAmbient(node.arguments?.[0]);
          if (ambient !== undefined) {
            report(
              node,
              `\`oracleFixedSeed\` takes a fixed number, but this one reads \`${ambient}\`.`,
            );
          }
        }
      },
      MemberExpression(node) {
        if (!isProcessEnv(node.object)) {
          return;
        }
        const variable = memberName(node);
        if (variable !== undefined && isReplayVariable(variable)) {
          replayVariable(node, variable);
        }
      },
      VariableDeclarator(node) {
        if (node.id?.type !== "ObjectPattern" || !isProcessEnv(node.init)) {
          return;
        }
        for (const property of node.id.properties ?? []) {
          const variable = property?.type === "Property" ? propertyName(property) : undefined;
          if (property !== null && variable !== undefined && isReplayVariable(variable)) {
            replayVariable(property, variable);
          }
        }
      },
    };
  },
};

function isTypeLevel(node: AstNode): boolean {
  let current = node.parent ?? undefined;
  while (current !== undefined) {
    if (current.type.startsWith("TS") && !isValueWrapper(current)) {
      return true;
    }
    current = current.parent ?? undefined;
  }
  return false;
}

function literalString(node: AstNode | null | undefined): string | undefined {
  const inner = bare(node);
  if (inner?.type === "Literal" && typeof inner.value === "string") {
    return inner.value;
  }
  if (inner?.type === "TemplateLiteral" && (inner.expressions?.length ?? 0) === 0) {
    return inner.quasis?.[0]?.value?.cooked ?? undefined;
  }
  return undefined;
}

function plainMember(node: AstNode | null | undefined, name: string): AstNode | undefined {
  const inner = bare(node);
  return inner?.type === "MemberExpression" &&
    inner.computed !== true &&
    inner.optional !== true &&
    inner.property?.type === "Identifier" &&
    inner.property.name === name
    ? inner
    : undefined;
}

function isPlainIdentifier(node: AstNode | null | undefined, name: string): boolean {
  const inner = bare(node);
  return inner?.type === "Identifier" && inner.name === name;
}

function isGuardInit(node: AstNode | null | undefined): boolean {
  const init = bare(node);
  if (init?.type !== "ConditionalExpression") {
    return false;
  }
  const test = bare(init.test);
  const typeOf = bare(test?.left);
  const whenTrue = bare(single(init.consequent));
  const whenFalse = bare(init.alternate);
  const env = plainMember(whenFalse?.left, "NODE_ENV");
  const processEnv = plainMember(env?.object, "env");
  return (
    test?.type === "BinaryExpression" &&
    test.operator === "===" &&
    typeOf?.type === "UnaryExpression" &&
    typeOf.operator === "typeof" &&
    isPlainIdentifier(typeOf.argument, "process") &&
    literalString(test.right) === "undefined" &&
    whenTrue?.type === "Literal" &&
    whenTrue.value === false &&
    whenFalse?.type === "BinaryExpression" &&
    whenFalse.operator === "!==" &&
    processEnv !== undefined &&
    isPlainIdentifier(processEnv.object, "process") &&
    literalString(whenFalse.right) === "production"
  );
}

function bindsName(pattern: AstNode | null | undefined, name: string): boolean {
  let found = false;
  bindPattern(pattern, undefined, (bound) => {
    found ||= bound === name;
  });
  return found;
}

function declaresName(statement: AstNode, name: string): boolean {
  const inner =
    statement.type === "ExportNamedDeclaration"
      ? (single(statement.declaration) ?? statement)
      : statement;
  if (inner.type === "VariableDeclaration") {
    return (inner.declarations ?? []).some((declarator) => bindsName(declarator.id, name));
  }
  return (
    (inner.type === "FunctionDeclaration" || inner.type === "ClassDeclaration") &&
    inner.id?.name === name
  );
}

function isGuardStatement(statement: AstNode): boolean {
  const declarators = statement.declarations ?? [];
  const [declarator] = declarators;
  return (
    statement.type === "VariableDeclaration" &&
    statement.kind === "const" &&
    declarators.length === 1 &&
    declarator?.id?.type === "Identifier" &&
    declarator.id.name === "probing" &&
    isGuardInit(declarator.init)
  );
}

type GuardFinding = "guarded" | "unguarded" | "module";

function blockStatements(node: AstNode): ReadonlyArray<AstNode> | undefined {
  if (node.type === "BlockStatement" || node.type === "StaticBlock") {
    return list(node.body);
  }
  return node.type === "SwitchCase" ? list(node.consequent) : undefined;
}

function guardOf(statement: AstNode): GuardFinding {
  let child = statement;
  let node = statement.parent ?? undefined;
  while (node !== undefined) {
    if (FUNCTION_TYPES.has(node.type)) {
      return "unguarded";
    }
    const statements = blockStatements(node);
    if (statements !== undefined) {
      const index = statements.indexOf(child);
      const declared = statements.findIndex((candidate) => declaresName(candidate, "probing"));
      if (declared !== -1) {
        const declaration = statements[declared];
        return declaration !== undefined && declared < index && isGuardStatement(declaration)
          ? "guarded"
          : "unguarded";
      }
    }
    if (node.type === "CatchClause" && bindsName(node.param, "probing")) {
      return "unguarded";
    }
    if (
      (node.type === "ForStatement" ||
        node.type === "ForInStatement" ||
        node.type === "ForOfStatement") &&
      ((node.type === "ForStatement" ? node.init : node.left)?.declarations ?? []).some(
        (declarator) => bindsName(declarator.id, "probing"),
      )
    ) {
      return "unguarded";
    }
    child = node;
    node = node.parent ?? undefined;
  }
  return "module";
}

function forbiddenCondition(node: AstNode | null | undefined): boolean {
  const start = bare(node);
  if (start === undefined) {
    return true;
  }
  let forbidden = false;
  walk(start, (child) => {
    if (
      FORBIDDEN_CONDITION.has(child.type) ||
      (child.type === "UnaryExpression" && child.operator === "delete") ||
      (child.type === "ArrowFunctionExpression" && single(child.body)?.type === "BlockStatement")
    ) {
      forbidden = true;
    }
    return !forbidden;
  });
  return forbidden;
}

function probeProblem(member: AstNode): string | undefined {
  if (member.type !== "MemberExpression" || member.computed === true || member.optional === true) {
    return "reach the hook as the plain member `globalThis.__oracleProbe`";
  }
  let receiver = bare(member.object);
  if (receiver?.type === "TSAsExpression") {
    receiver = bare(receiver.expression);
  }
  if (!isPlainIdentifier(receiver, "globalThis")) {
    return "call the hook on `globalThis`";
  }
  const call = member.parent;
  if (call?.type !== "CallExpression" || bare(call.callee) !== member || call.optional !== true) {
    return "call the hook optionally, `globalThis.__oracleProbe?.(...)`";
  }
  const args = call.arguments ?? [];
  if (args.length !== 2 || args.some((arg) => arg?.type === "SpreadElement")) {
    return "pass exactly a probe name and a condition";
  }
  if (!PROBE_NAME.test(literalString(args[0]) ?? "")) {
    return "name the probe with a string literal `package#name`";
  }
  if (forbiddenCondition(args[1])) {
    return "keep the condition free of assignments, updates, `new`, `delete`, `await`, `yield`, and function bodies";
  }
  const chain = call.parent?.type === "ChainExpression" ? call.parent : call;
  const guard = chain.parent;
  if (
    guard?.type !== "LogicalExpression" ||
    guard.operator !== "&&" ||
    guard.right !== chain ||
    !isPlainIdentifier(guard.left, "probing") ||
    guard.parent?.type !== "ExpressionStatement"
  ) {
    return "write the probe as its own statement `probing && globalThis.__oracleProbe?.(...)`";
  }
  const found = guardOf(guard.parent);
  if (found === "module") {
    return "probe inside a function: a module-level guard is not folded away, so the probe would ship";
  }
  if (found === "unguarded") {
    return "declare the `probing` guard alone as a const, before the probe, in a block that encloses it in the same function";
  }
  return undefined;
}

function isPatternKey(node: AstNode): boolean {
  const parent = node.parent;
  return (
    parent?.type === "Property" && parent.key === node && parent.parent?.type === "ObjectPattern"
  );
}

const probeForm: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "In production source, every __oracleProbe call uses the exact dead-code-strippable form the gap check recognizes.",
    },
    schema: [],
  },
  create(context) {
    const file = basename(context.filename);
    if (isTestSupportFile(file) || !isSourceFile(file)) {
      return {};
    }
    const problem = (node: AstNode, detail: string): void => {
      context.report({
        node,
        message: oracleMessage(
          `Oracle probes must use the one form a production build strips and the gap check recognizes: ${PROBE_FORM}. Here: ${detail}.`,
          "oracle/probe-form",
        ),
      });
    };
    const check = (node: AstNode, member: AstNode): void => {
      if (isTypeLevel(node)) {
        return;
      }
      const found = probeProblem(member);
      if (found !== undefined) {
        problem(node, found);
      }
    };
    const keyed = (node: AstNode): void => {
      const parent = node.parent;
      if (
        parent?.type === "MemberExpression" &&
        parent.computed === true &&
        parent.property === node
      ) {
        check(node, parent);
      } else if (isPatternKey(node) && !isTypeLevel(node)) {
        problem(
          node,
          "call the hook as `globalThis.__oracleProbe?.(...)`, never through a destructured binding",
        );
      }
    };
    return {
      Identifier(node) {
        if (node.name !== PROBE_HOOK) {
          return;
        }
        const parent = node.parent;
        if (
          parent?.type === "MemberExpression" &&
          parent.property === node &&
          parent.computed !== true
        ) {
          check(node, parent);
        } else if (isPatternKey(node)) {
          keyed(node);
        } else if (parent?.type !== "Property" && parent?.type !== "MethodDefinition") {
          check(node, node);
        }
      },
      Literal(node) {
        if (node.value === PROBE_HOOK) {
          keyed(node);
        }
      },
      TemplateLiteral(node) {
        if (literalString(node) === PROBE_HOOK) {
          keyed(node);
        }
      },
    };
  },
};

type OracleWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly kind: StarshipKind;
  readonly uiServerPaths?: ReadonlyArray<string>;
};

type RequireOracleTestsOption = {
  readonly root?: string;
  readonly workspaces: ReadonlyArray<OracleWorkspace>;
  readonly e2e: ReadonlySet<string>;
  readonly harnesses: ReadonlySet<string>;
};

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const absolute = resolve(path);
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(canonical(parent), basename(absolute));
  }
}

function canonicalFile(path: string): string {
  return join(canonical(dirname(resolve(path))), basename(path));
}

function normalize(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

function owningWorkspace(
  workspaces: ReadonlyArray<OracleWorkspace>,
  rel: string,
): OracleWorkspace | undefined {
  let best: OracleWorkspace | undefined;
  for (const workspace of workspaces) {
    const inside =
      workspace.dir === "." || rel === workspace.dir || rel.startsWith(`${workspace.dir}/`);
    if (inside && (best === undefined || depth(workspace.dir) > depth(best.dir))) {
      best = workspace;
    }
  }
  return best;
}

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length;
}

function workspaceRelative(dir: string, rel: string): string {
  return dir === "." ? rel : rel.slice(dir.length + 1);
}

const RequireOracleTestsOptions = Schema.Struct({
  root: Schema.optionalKey(Schema.String),
  workspaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        dir: Schema.String,
        kind: StarshipKind,
        db: Schema.optionalKey(Schema.String),
        uiServerPaths: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
  e2e: Schema.optionalKey(Schema.Array(Schema.String)),
  harnesses: Schema.optionalKey(Schema.Array(Schema.String)),
});

const decodeRequireOracleTestsOptions = Schema.decodeUnknownOption(RequireOracleTestsOptions);

function requireOracleTestsOption(
  options: ReadonlyArray<unknown> | undefined,
): RequireOracleTestsOption {
  const decoded = Option.getOrUndefined(decodeRequireOracleTestsOptions(options?.[0]));
  const base = {
    workspaces: decoded?.workspaces ?? [],
    e2e: new Set(decoded?.e2e ?? []),
    harnesses: harnessesOf(options),
  };
  return decoded?.root === undefined ? base : { ...base, root: decoded.root };
}

type TestCode = {
  readonly node: AstNode;
  readonly what: string;
};

function registrationLabel(node: AstNode, harnesses: ReadonlySet<string>): string | undefined {
  const registration = registrationCall(node, SUITE_REGISTRARS, harnesses);
  return registration === undefined
    ? undefined
    : [registration.name, ...registration.modifiers].join(".");
}

function testCodeOf(node: AstNode, harnesses: ReadonlySet<string>): TestCode | undefined {
  const reference = moduleReference(node);
  if (reference !== undefined) {
    return TEST_RUNNERS.has(reference.specifier) && !reference.typeOnly
      ? { node, what: `it imports the test runner "${reference.specifier}"` }
      : undefined;
  }
  const label = registrationLabel(node, harnesses);
  return label === undefined ? undefined : { node, what: `it registers tests with \`${label}\`` };
}

function findTestCode(program: AstNode, harnesses: ReadonlySet<string>): TestCode | undefined {
  let found: TestCode | undefined;
  walk(program, (node) => {
    if (found !== undefined) {
      return false;
    }
    found = testCodeOf(node, harnesses);
    return found === undefined;
  });
  return found;
}

const TEST_KIND_FILES = "a *.oracle.test.*, *.contract.test.*, or *.e2e.test.* file";

const requireOracleTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Every test file names its kind (*.oracle.test.*, *.contract.test.*, or *.e2e.test.*) and sits where its workspace kind allows it; a testkit (*.testkit.*) registers no test; and a production file outside tooling and test-harness workspaces holds no test code.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          workspaces: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                dir: { type: "string" },
                kind: { type: "string" },
                db: { type: "string" },
                uiServerPaths: { type: "array", items: { type: "string" } },
              },
              required: ["name", "dir", "kind"],
            },
          },
          e2e: { type: "array", items: { type: "string" } },
          harnesses: HARNESSES_SCHEMA,
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const file = basename(context.filename);
    if (!isSourceFile(file)) {
      return {};
    }
    const option = requireOracleTestsOption(context.options);
    const root = canonical(option.root ?? findRepoRoot(context.filename));
    const rel = normalize(relative(root, canonicalFile(context.filename)));
    const workspace = owningWorkspace(option.workspaces, rel);
    if (workspace === undefined) {
      return {};
    }
    const report = (node: AstNode, detail: string): void => {
      context.report({ node, message: oracleMessage(detail, "oracle/require-oracle-tests") });
    };
    if (isTestFile(file)) {
      const placement = evaluateTestPlacement({
        kind: workspace.kind,
        fileRelative: workspaceRelative(workspace.dir, rel),
        uiServerPaths: workspace.uiServerPaths,
        isE2eWorkspace: option.e2e.has(workspace.name),
      });
      return placement.allowed ? {} : { Program: (node) => report(node, `${placement.detail}.`) };
    }
    if (isTestkitFile(file)) {
      return {
        CallExpression(node) {
          const label = isOraclePropertyCall(node)
            ? "oracleProperty"
            : registrationLabel(node, option.harnesses);
          if (label !== undefined) {
            report(
              node,
              `\`${label}\` registers a test in a testkit, and neither \`bun test\` nor \`starship oracle\` runs testkits. Keep the fixtures, models, and helpers here, and register the test in ${TEST_KIND_FILES} that imports them.`,
            );
          }
        },
      };
    }
    if (workspace.kind === "tooling" || option.harnesses.has(workspace.name)) {
      return {};
    }
    return {
      Program(node) {
        const found = findTestCode(node, option.harnesses);
        if (found !== undefined) {
          report(
            found.node,
            `${rel} is production code of a \`kind: "${workspace.kind}"\` workspace, but it holds test code: ${found.what}. Move the test into ${TEST_KIND_FILES}, and shared test support into a *.testkit.* file.`,
          );
        }
      },
    };
  },
};

const constLookup: StaticLookup = (identifier) => {
  const declaration = declarationOf(identifier);
  return declaration?.kind === "variable" &&
    declaration.declarationKind === "const" &&
    declaration.path?.length === 0
    ? single(declaration.node.init)
    : undefined;
};

function lawText(call: AstNode, field: string): { node: AstNode; text: string } | undefined {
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
}

export const DEFAULT_MAX_STATEMENT_CHARS = 750;

const ConciseOptions = Schema.Struct({ maxChars: Schema.optionalKey(Schema.Int) });

const decodeConciseOptions = Schema.decodeUnknownOption(ConciseOptions);

const lawConcise: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep each oracleProperty law.statement within maxChars characters (750 by default), counted after collapsing whitespace, so a reviewer can read and approve the law.",
    },
    schema: [
      {
        type: "object",
        properties: { maxChars: { type: "integer", minimum: 1 } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    if (!inOracleFile(context)) {
      return {};
    }
    const option = Option.getOrUndefined(decodeConciseOptions(context.options?.[0]));
    const maxChars = option?.maxChars ?? DEFAULT_MAX_STATEMENT_CHARS;
    return {
      CallExpression(node) {
        if (!isOraclePropertyCall(node)) {
          return;
        }
        const statement = lawText(node, "statement");
        const length = statement === undefined ? 0 : normalizeLawText(statement.text).length;
        if (statement === undefined || length <= maxChars) {
          return;
        }
        context.report({
          node: statement.node,
          message: oracleMessage(
            `This law.statement has ${length} characters, over the ${maxChars}-character limit. State the promise in three to five sentences in the GLOSSARY.md domain terms, and move histories, mechanics, and edge lists into the model, the constructed histories, or limits.`,
            "oracle/law-concise",
          ),
        });
      },
    };
  },
};

const FAKE_ATTRIBUTION: ReadonlyArray<RegExp> = [
  /\bDecision by\b.+\(GitHub\s+[^)]+\)/i,
  /\(GitHub\s+[^)]+\)/i,
];

const noFakeAttribution: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep person and GitHub approval stamps out of oracleProperty law.authority; authority points to where the rule is documented.",
    },
    schema: [],
  },
  create(context) {
    if (!inOracleFile(context)) {
      return {};
    }
    return {
      CallExpression(node) {
        if (!isOraclePropertyCall(node)) {
          return;
        }
        const authority = lawText(node, "authority");
        if (
          authority === undefined ||
          !FAKE_ATTRIBUTION.some((pattern) => pattern.test(authority.text))
        ) {
          return;
        }
        context.report({
          node: authority.node,
          message: oracleMessage(
            "This law.authority carries a person's approval stamp, such as `Decision by <name> (GitHub <login>)`. An agent cannot prove who approved a law, and oracles.lock records human review. Point authority at where the rule is written: GLOSSARY.md, a CONTEXT.md, an ADR, or an external spec.",
            "oracle/no-fake-attribution",
          ),
        });
      },
    };
  },
};

export const oraclePlugin: OracleLintPlugin = {
  meta: { name: "oracle" },
  rules: {
    "no-direct-tanstack": noDirectTanstack,
    "no-unit-test": noUnitTest,
    "oracle-property-only": oraclePropertyOnly,
    "pure-model": purePart,
    "replayable-seed": replayableSeed,
    "probe-form": probeForm,
    "require-oracle-tests": requireOracleTests,
    "law-concise": lawConcise,
    "no-fake-attribution": noFakeAttribution,
  },
};

export default oraclePlugin;
