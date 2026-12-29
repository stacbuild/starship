import { Array, Function, Option, Record, Schema, String } from "effect";
import { join, posix } from "node:path";
import { isRecord, keyName, programStatements, stringValue } from "./ast.ts";
import { isSourceFile } from "./files.ts";
import type { LoadProgram } from "./module-links.ts";
import { exportedSite, readText, resolveModule } from "./module-links.ts";
import { walkPackage } from "./package-files.ts";

const Manifest = Schema.Struct({ exports: Schema.optionalKey(Schema.Unknown) });

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));

function targetsOf(exports: unknown): ReadonlyArray<string> {
  if (typeof exports === "string") {
    return [posix.normalize(exports)];
  }
  if (Array.isArray(exports)) {
    return Array.flatMap(exports, targetsOf);
  }
  return isRecord(exports) ? Array.flatMap(Record.values(exports), targetsOf) : [];
}

function targetMatches(target: string, file: string): boolean {
  const [prefix = "", ...rest] = String.split(target, "*");
  const suffix = rest.at(-1);
  return suffix === undefined
    ? file === target
    : file.length > prefix.length + suffix.length &&
        String.startsWith(prefix)(file) &&
        String.endsWith(suffix)(file);
}

function reexports(path: string, load: LoadProgram): ReadonlyArray<string> {
  const program = load(path);
  return Array.flatMap(program === undefined ? [] : programStatements(program), (statement) => {
    if (statement.exportKind === "type") {
      return [];
    }
    if (statement.type === "ExportAllDeclaration") {
      const target = resolveModule(path, stringValue(statement.source) ?? "");
      return target === undefined ? [] : [target];
    }
    return statement.type === "ExportNamedDeclaration"
      ? Array.flatMap(statement.specifiers ?? [], (specifier) => {
          const name = specifier?.exportKind === "type" ? undefined : keyName(specifier?.exported);
          const site =
            name === undefined ? undefined : exportedSite(path, name, load, new Set<string>());
          return site === undefined ? [] : [site.path];
        })
      : [];
  });
}

export const exportedFiles: {
  (load: LoadProgram): (packageDir: string) => ReadonlySet<string>;
  (packageDir: string, load: LoadProgram): ReadonlySet<string>;
} = Function.dual(2, (packageDir: string, load: LoadProgram): ReadonlySet<string> => {
  const manifest = Option.getOrUndefined(
    decodeManifest(readText(join(packageDir, "package.json")) ?? ""),
  );
  const targets = targetsOf(manifest?.exports);
  const exported = new Set<string>();
  const queue = Array.map(
    Array.filter(
      targets.length === 0 ? [] : walkPackage(packageDir, packageDir, isSourceFile),
      (file) => Array.some(targets, (target) => targetMatches(target, file)),
    ),
    (file) => join(packageDir, file),
  );
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (!exported.has(path)) {
      exported.add(path);
      queue.push(...reexports(path, load));
    }
  }
  return exported;
});
