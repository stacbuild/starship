import { Array, Option, String } from "effect";
import type { AstNode } from "../lint/rules/ast.ts";
import { memberName, propertyName } from "../lint/rules/ast.ts";
import { FUNCTION_TYPES, walkAst } from "../lint/rules/branches.ts";
import type { HttpRequest } from "./e2e-paths.ts";
import { isPath } from "./e2e-paths.ts";
import type { Param, Ref, Values } from "./e2e-values.ts";
import { argumentsOf, createValues, isWholeText, propertyValue, unwrapped } from "./e2e-values.ts";

const HTTP_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "QUERY",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

const FETCHERS: ReadonlySet<string> = new Set([
  "fetch",
  "$fetch",
  "ofetch",
  "axios",
  "ky",
  "request",
  "Request",
]);

const NAVIGATIONS: ReadonlySet<string> = new Set([
  "goto",
  "open",
  "visit",
  "navigate",
  "EventSource",
]);

const INTERCEPTORS: ReadonlySet<string> = new Set(["route", "waitForRequest", "waitForResponse"]);

const KEYED_FUNCTIONS: ReadonlySet<string> = new Set([
  "Property",
  "MethodDefinition",
  "PropertyDefinition",
]);

const URL_PROPERTIES = ["url", "path", "pathname", "href"] as const;

type Method =
  | { readonly kind: "known"; readonly method: string }
  | { readonly kind: "dynamic"; readonly from: ReadonlyArray<Ref> };

type Sent = {
  readonly method: Method;
  readonly urls: ReadonlyArray<Ref>;
};

type HelperUse = {
  readonly index: number;
  readonly method: string | undefined;
  readonly forwarded: number | undefined;
  readonly fallback: Ref | undefined;
};

type Helpers = ReadonlyMap<string, ReadonlyArray<HelperUse>>;

const GET: Method = { kind: "known", method: "GET" };

const UNKNOWN: Method = { kind: "dynamic", from: [] };

function httpMethodOf(name: string | undefined): string | undefined {
  const method = name === "del" ? "DELETE" : name === undefined ? "" : String.toUpperCase(name);
  return HTTP_METHODS.has(method) ? method : undefined;
}

const verbMethod = (name: string): string | undefined =>
  name === String.toLowerCase(name) ? httpMethodOf(name) : undefined;

function methodIn(values: Values, ref: Ref): string | undefined {
  const [text, ...others] = values.texts(ref);
  return text !== undefined && others.length === 0 && HTTP_METHODS.has(text) ? text : undefined;
}

function optionsMethod(values: Values, options: Ref): Method {
  const [value, ...others] = values.of(options);
  if (value?.node.type !== "ObjectExpression" || others.length > 0) {
    return { kind: "dynamic", from: [options] };
  }
  const { node, scope } = value;
  const own = propertyValue(node, "method");
  if (own !== undefined) {
    const ref = { node: own, scope };
    const [text, ...rest] = values.texts(ref);
    const method = rest.length === 0 ? httpMethodOf(text) : undefined;
    return method === undefined ? { kind: "dynamic", from: [ref] } : { kind: "known", method };
  }
  const spreads = Array.flatMap(node.properties ?? [], (property) =>
    property?.type === "SpreadElement" &&
    property.argument !== null &&
    property.argument !== undefined
      ? [optionsMethod(values, { node: property.argument, scope })]
      : [],
  );
  const dynamic = Array.flatMap(spreads, (spread) =>
    spread.kind === "dynamic" ? spread.from : [],
  );
  return dynamic.length > 0
    ? { kind: "dynamic", from: dynamic }
    : (Option.getOrUndefined(
        Array.findLast(spreads, (spread) => spread.kind === "known" && spread !== GET),
      ) ?? GET);
}

function forwardedMethod(values: Values, ref: Ref): Method {
  const [text, ...others] = values.texts(ref);
  const method = others.length === 0 ? httpMethodOf(text) : undefined;
  return method === undefined ? optionsMethod(values, ref) : { kind: "known", method };
}

function fetchMethod(values: Values, args: ReadonlyArray<Ref>): Method {
  const [first, ...rest] = args;
  const [options] =
    first !== undefined &&
    Array.some(values.of(first), ({ node }) => node.type === "ObjectExpression")
      ? [first]
      : rest;
  return options === undefined ? GET : optionsMethod(values, options);
}

function urlRefs(values: Values, ref: Ref): ReadonlyArray<Ref> {
  const objects = Array.filter(values.of(ref), ({ node }) => node.type === "ObjectExpression");
  return [
    ref,
    ...Array.flatMap(objects, ({ node, scope }) =>
      Array.flatMap(URL_PROPERTIES, (name) => {
        const url = propertyValue(node, name);
        return url === undefined ? [] : [{ node: url, scope }];
      }),
    ),
  ];
}

function interceptions(values: Values, args: ReadonlyArray<Ref>): ReadonlyArray<Sent> {
  const [matcher] = args;
  if (matcher === undefined) {
    return [];
  }
  const predicates = Array.filter(values.of(matcher), ({ node }) => FUNCTION_TYPES.has(node.type));
  if (predicates.length === 0) {
    return [{ method: UNKNOWN, urls: [matcher] }];
  }
  return Array.map(predicates, ({ node: predicate, scope }) => {
    const urls: Array<Ref> = [];
    const methods = new Set<string>();
    walkAst(predicate, (node, ancestors) => {
      if (isWholeText(node, ancestors)) {
        const ref = { node, scope: [...scope, ...ancestors] };
        const method = methodIn(values, ref);
        if (method === undefined) {
          urls.push(ref);
        } else {
          methods.add(method);
        }
      }
    });
    const [method, ...others] = methods;
    return {
      method: method === undefined || others.length > 0 ? UNKNOWN : { kind: "known", method },
      urls,
    };
  });
}

function calledName(callee: AstNode | undefined): string | undefined {
  return callee?.type === "Identifier"
    ? callee.name
    : callee?.type === "MemberExpression"
      ? memberName(callee)
      : undefined;
}

function builtIn(values: Values, name: string, args: ReadonlyArray<Ref>): ReadonlyArray<Sent> {
  const [first] = args;
  const verb = verbMethod(name);
  if (first === undefined) {
    return [];
  }
  if (verb !== undefined) {
    return [{ method: { kind: "known", method: verb }, urls: urlRefs(values, first) }];
  }
  if (FETCHERS.has(name)) {
    return [{ method: fetchMethod(values, args), urls: urlRefs(values, first) }];
  }
  if (NAVIGATIONS.has(name)) {
    return [{ method: GET, urls: [first] }];
  }
  return INTERCEPTORS.has(name) ? interceptions(values, args) : [];
}

function throughHelper(
  values: Values,
  uses: ReadonlyArray<HelperUse>,
  args: ReadonlyArray<Ref>,
): ReadonlyArray<Sent> {
  return Array.flatMap(uses, ({ index, method, fallback, forwarded }) => {
    const url = args[index];
    if (url === undefined) {
      return [];
    }
    const option = forwarded === undefined ? undefined : (args[forwarded] ?? fallback);
    return [
      {
        method:
          method !== undefined
            ? ({ kind: "known", method } as const)
            : forwarded === undefined
              ? UNKNOWN
              : option === undefined
                ? GET
                : forwardedMethod(values, option),
        urls: urlRefs(values, url),
      },
    ];
  });
}

function sentByCall(values: Values, helpers: Helpers, node: AstNode, scope: Ref["scope"]) {
  const args = Array.map(argumentsOf(node), (argument) => ({ node: argument, scope }));
  const callee = unwrapped(node.callee);
  const curried =
    callee?.type === "CallExpression" && calledName(unwrapped(callee.callee)) === "make"
      ? Array.map(argumentsOf(callee), (argument) => ({ node: argument, scope }))
      : [];
  const explicit = Option.getOrUndefined(
    Array.findFirst([...curried, ...args], (ref) => methodIn(values, ref) !== undefined),
  );
  const method = explicit === undefined ? undefined : methodIn(values, explicit);
  if (method !== undefined) {
    return [
      {
        method: { kind: "known" as const, method },
        urls: Array.filter(args, (ref) => ref !== explicit),
      },
    ];
  }
  const name = calledName(callee) ?? "";
  const uses = helpers.get(name) ?? [];
  const own = builtIn(values, name, args);
  return uses.length > 0 && (callee?.type === "Identifier" || own.length === 0)
    ? throughHelper(values, uses, args)
    : own;
}

function described(values: Values, node: AstNode, scope: Ref["scope"]): ReadonlyArray<Sent> {
  const method =
    node.type === "ObjectExpression" ? optionsMethod(values, { node, scope }) : undefined;
  return method?.kind === "known" && propertyValue(node, "method") !== undefined
    ? [{ method, urls: urlRefs(values, { node, scope }).slice(1) }]
    : [];
}

function helperName({ fn, fnScope }: Param): string | undefined {
  if (fn.type === "FunctionDeclaration") {
    return fn.id?.name;
  }
  const holder = Option.getOrUndefined(
    Array.findLast(fnScope, ({ type }) => type !== "CallExpression"),
  );
  return holder?.type === "VariableDeclarator"
    ? holder.id?.name
    : holder !== undefined && KEYED_FUNCTIONS.has(holder.type)
      ? propertyName(holder.key)
      : undefined;
}

type Located = { readonly name: string; readonly use: HelperUse };

function helperUse(values: Values, method: Method, { fn, fnScope, index }: Param): HelperUse {
  const forwarded =
    method.kind === "known"
      ? undefined
      : Option.getOrUndefined(
          Array.findFirst(
            Array.flatMap(method.from, (ref) => values.params(ref)),
            (param) => param.fn === fn,
          ),
        );
  const declared = forwarded === undefined ? undefined : fn.params?.[forwarded.index];
  return {
    index,
    method: method.kind === "known" ? method.method : undefined,
    forwarded: forwarded?.index,
    fallback:
      declared?.type === "AssignmentPattern" &&
      declared.right !== null &&
      declared.right !== undefined
        ? { node: declared.right, scope: fnScope }
        : undefined,
  };
}

function helperUses(values: Values, { method, urls }: Sent): ReadonlyArray<Located> {
  const params = Array.flatMap(urls, (url) => values.params(url));
  return Array.flatMap(params, (param) => {
    const name = helperName(param);
    return name === undefined ? [] : [{ name, use: helperUse(values, method, param) }];
  });
}

function sentIn(
  programs: ReadonlyArray<AstNode>,
  values: Values,
  helpers: Helpers,
): ReadonlyArray<Sent> {
  const sent: Array<Sent> = [];
  for (const program of programs) {
    walkAst(program, (node, ancestors) => {
      if (node.type === "CallExpression" || node.type === "NewExpression") {
        sent.push(...sentByCall(values, helpers, node, [...ancestors]));
      } else if (node.type === "ObjectExpression") {
        sent.push(...described(values, node, [...ancestors]));
      }
    });
  }
  return sent;
}

function helpersOf(values: Values, sent: ReadonlyArray<Sent>): Helpers {
  const helpers = new Map<string, ReadonlyArray<HelperUse>>();
  for (const { name, use } of Array.flatMap(sent, (request) => helperUses(values, request))) {
    const known = helpers.get(name) ?? [];
    const repeated = Array.some(
      known,
      ({ index, method, forwarded }) =>
        index === use.index && method === use.method && forwarded === use.forwarded,
    );
    helpers.set(name, repeated ? known : [...known, use]);
  }
  return helpers;
}

const sizeOf = (helpers: Helpers): number =>
  Array.reduce([...helpers.values()], 0, (total, uses) => total + uses.length);

export function httpRequests(programs: ReadonlyArray<AstNode>): ReadonlyArray<HttpRequest> {
  const values = createValues(programs);
  let helpers: Helpers = new Map();
  let sent = sentIn(programs, values, helpers);
  let next = helpersOf(values, sent);
  while (sizeOf(next) > sizeOf(helpers)) {
    helpers = next;
    sent = sentIn(programs, values, helpers);
    next = helpersOf(values, sent);
  }
  const requests = Array.flatMap(sent, ({ method, urls }) =>
    Array.map(
      Array.filter(
        Array.flatMap(urls, (url) => values.texts(url)),
        isPath,
      ),
      (path) => ({ method: method.kind === "known" ? method.method : undefined, path }),
    ),
  );
  return [
    ...new Map(
      Array.map(requests, (request) => [`${request.method} ${request.path}`, request]),
    ).values(),
  ];
}
