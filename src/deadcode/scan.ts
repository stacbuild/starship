import { Array, Function, Option, Order, String } from "effect";
import { parseSync } from "oxc-parser";
import type { StaticExportEntry, StaticImportEntry } from "oxc-parser";
import { ALL_NAMES } from "./graph.ts";

export type ScannedReference = {
  readonly specifier: string;
  readonly names: ReadonlyArray<string>;
};

export type ScannedExport = {
  readonly name: string;
  readonly type: boolean;
  readonly local: boolean;
  readonly from?: { readonly specifier: string; readonly name: string };
};

export type ScannedModule = {
  readonly references: ReadonlyArray<ScannedReference>;
  readonly exports: ReadonlyArray<ScannedExport>;
  readonly stars: ReadonlyArray<string>;
  readonly prefixes: ReadonlyArray<string>;
  readonly globs: ReadonlyArray<string>;
  readonly urls: ReadonlyArray<string>;
  readonly literals: ReadonlyArray<string>;
  readonly open: boolean;
};

const STATIC_LITERAL = /^(["'`])([^"'`$]*)\1$/;

const TEMPLATE_PREFIX = /^`([^`$]*)\$\{/;

const META_CALL = /^\s*\.\s*(resolve|glob)\s*(?:<[^>]*>)?\(\s*\[?\s*(["'`])([^"'`$]+)\2/d;

const REQUIRE = /(?<![\w$.])require\s*\(\s*(["'`])([^"'`$\n]+)\1\s*\)/dg;

const TYPE_QUERY =
  /(?<![\w$.])import\s*\(\s*(["'`])([^"'`$\n]+)\1\s*\)(?:\s*\.\s*([A-Za-z_$][\w$]*))?/dg;

const URL_REFERENCE = /new\s+URL\(\s*(["'`])(\.{1,2}\/[^"'`$\n]+)\1\s*,\s*import\.meta\.url/dg;

const PATH_LITERAL = /(["'`])([^"'`\s$]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs))\1/dg;

const DECLARATION_EXPORT =
  /^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|const|let|var|enum|interface|namespace|module|type\s+[A-Za-z_$])/;

const IDENTIFIER_SPECIAL = /[$]/g;

export function importedName(entry: StaticImportEntry): string {
  const kind: string = entry.importName.kind;
  return kind === "NamespaceObject"
    ? ALL_NAMES
    : kind === "Default"
      ? "default"
      : (entry.importName.name ?? "default");
}

function reexportedName(entry: StaticExportEntry): string {
  const kind: string = entry.importName.kind;
  return kind === "All" ? ALL_NAMES : (entry.importName.name ?? "default");
}

function exportedName(entry: StaticExportEntry): string | undefined {
  const kind: string = entry.exportName.kind;
  return kind === "Default" ? "default" : (entry.exportName.name ?? undefined);
}

function occurrences(text: string, name: string): number {
  const escaped = String.replaceAll(IDENTIFIER_SPECIAL, globalThis.String.raw`\$&`)(name);
  return (
    Option.getOrNull(String.match(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, "g"))(text))
      ?.length ?? 0
  );
}

function usedLocally(text: string, statementStart: number, local: string | null): boolean {
  if (local === null) {
    return false;
  }
  const own = DECLARATION_EXPORT.test(String.slice(statementStart, statementStart + 200)(text))
    ? 1
    : 2;
  return occurrences(text, local) > own;
}

function matchesOf(
  pattern: RegExp,
  text: string,
): ReadonlyArray<{ readonly at: number; readonly groups: ReadonlyArray<string | undefined> }> {
  return Array.map([...String.matchAll(pattern)(text)], (match) => ({
    at: match.indices?.[1]?.[0] ?? match.index ?? 0,
    groups: [...match],
  }));
}

function mergeExports(exports: ReadonlyArray<ScannedExport>): ReadonlyArray<ScannedExport> {
  const byName = new Map<string, ScannedExport>();
  for (const entry of exports) {
    const known = byName.get(entry.name);
    byName.set(
      entry.name,
      known === undefined
        ? entry
        : { ...known, type: known.type && entry.type, local: known.local || entry.local },
    );
  }
  return [...byName.values()];
}

export const scanModule: {
  (text: string): (file: string) => ScannedModule;
  (file: string, text: string): ScannedModule;
} = Function.dual(2, (file: string, text: string): ScannedModule => {
  const record = parseSync(/\.[cm]?[jt]sx?$/.test(file) ? file : `${file}.ts`, text).module;
  const consumed = new Set<number>();
  const references: Array<ScannedReference> = [];
  const exports: Array<{ readonly at: number; readonly entry: ScannedExport }> = [];
  const stars: Array<string> = [];
  const prefixes: Array<string> = [];
  const globs: Array<string> = [];
  let open = false;

  for (const statement of record.staticImports) {
    consumed.add(statement.moduleRequest.start);
    references.push({
      specifier: statement.moduleRequest.value,
      names: Array.map(statement.entries, importedName),
    });
  }
  for (const statement of record.staticExports) {
    for (const entry of statement.entries) {
      const request = entry.moduleRequest;
      const name = exportedName(entry);
      if (request !== null) {
        consumed.add(request.start);
      }
      if (request !== null && name === undefined) {
        stars.push(request.value);
      } else if (request !== null && name !== undefined) {
        exports.push({
          at: entry.start,
          entry: {
            name,
            type: entry.isType,
            local: false,
            from: { specifier: request.value, name: reexportedName(entry) },
          },
        });
      } else if (name !== undefined) {
        exports.push({
          at: entry.start,
          entry: {
            name,
            type: entry.isType,
            local: usedLocally(text, statement.start, entry.localName.name),
          },
        });
      }
    }
  }
  for (const call of record.dynamicImports) {
    consumed.add(call.moduleRequest.start);
    const raw = String.slice(call.moduleRequest.start, call.moduleRequest.end)(text);
    const literal = STATIC_LITERAL.exec(raw)?.[2];
    const prefix = TEMPLATE_PREFIX.exec(raw)?.[1];
    if (literal !== undefined) {
      references.push({ specifier: literal, names: [ALL_NAMES] });
    } else if (prefix !== undefined && String.startsWith(".")(prefix)) {
      prefixes.push(prefix);
    } else {
      open = true;
    }
  }
  for (const meta of record.importMetas) {
    const call = META_CALL.exec(String.slice(meta.end, meta.end + 300)(text));
    const value = call?.[3];
    if (call !== null && value !== undefined) {
      consumed.add(meta.end + (call.indices?.[2]?.[0] ?? 0));
      if (call[1] === "resolve") {
        references.push({ specifier: value, names: [ALL_NAMES] });
      } else {
        globs.push(value);
      }
    }
  }
  for (const { at, groups } of matchesOf(REQUIRE, text)) {
    consumed.add(at);
    references.push({ specifier: groups[2] ?? "", names: [ALL_NAMES] });
  }
  for (const { at, groups } of matchesOf(TYPE_QUERY, text)) {
    if (!consumed.has(at)) {
      consumed.add(at);
      references.push({ specifier: groups[2] ?? "", names: [groups[3] ?? ALL_NAMES] });
    }
  }
  const urls = Array.map(matchesOf(URL_REFERENCE, text), ({ at, groups }) => {
    consumed.add(at);
    return groups[2] ?? "";
  });
  const literals = Array.flatMap(matchesOf(PATH_LITERAL, text), ({ at, groups }) =>
    consumed.has(at) ? [] : [groups[2] ?? ""],
  );
  return {
    references,
    exports: mergeExports(
      Array.map(
        Array.sort(
          exports,
          Order.mapInput(Order.Number, (item: { readonly at: number }) => item.at),
        ),
        ({ entry }) => entry,
      ),
    ),
    stars,
    prefixes,
    globs,
    urls,
    literals,
    open,
  };
});
