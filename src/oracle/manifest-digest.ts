import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { Option, Schema } from "effect";
import { sha256 } from "./digests.ts";

type ManifestRecord = typeof PackageRecord.Type;

type Manifest = {
  readonly path: string;
  readonly raw: string;
  readonly fields: ManifestRecord | undefined;
};

type ImportingFiles = {
  readonly manifests: ReadonlyArray<string>;
  readonly read: ReadonlyArray<string>;
  readonly run: ReadonlyArray<string>;
  readonly isRunKnown: boolean;
  readonly installed: ReadonlySet<string>;
};

type Subpaths = ReadonlySet<string> | "any";

const RESOLUTION_FIELDS: ReadonlyArray<string> = [
  "browser",
  "exports",
  "imports",
  "main",
  "module",
  "name",
  "sideEffects",
  "type",
  "types",
  "typesVersions",
  "typings",
  "workspaces",
];

const DEPENDENCY_FIELDS: ReadonlyArray<string> = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "overrides",
  "peerDependencies",
  "resolutions",
];

const OWN_NAME_SPEC = /^(?:catalog:|workspace:[*^~\d]|[^/:]*$)/;

const JSX_SUBPATHS: ReadonlyArray<string> = ["./jsx-runtime", "./jsx-dev-runtime"];

const REGEX_SYNTAX = /[.*+?^${}()|[\]\\]/g;

const PATTERN_SYNTAX = /[$\\*?#%]/;

const UNSETTLED_SUBPATH = /\/(?:\.{0,2})(?:\/|$)/;

const LOADING_CALL =
  /\b(?:import|require|import\.meta\.resolve|require\.resolve|Bun\.resolve|resolveSync)\s*\(/g;

const LITERAL_ARGUMENT = /\s*(["'])[^"'\\\n]*\1\s*[,)]/y;

const PASSED_LOADER =
  /\bcreateRequire\b|\b(?:import\.meta\.resolve|require\.resolve|Bun\.resolve|resolveSync)\b(?!\s*\()/;

const PackageRecord = Schema.Record(Schema.String, Schema.Json);

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PackageRecord));

const isRecord = Schema.is(PackageRecord);

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const readManifest = (path: string): Manifest | undefined => {
  const raw = readText(path);
  return raw === undefined
    ? undefined
    : { path, raw, fields: Option.getOrUndefined(decodeManifest(raw)) };
};

const nameOf = ({ fields }: Manifest): string | undefined => {
  const name = fields?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
};

const aliasesIn = ({ fields }: Manifest): ReadonlyArray<string> =>
  DEPENDENCY_FIELDS.flatMap((field) => {
    const declared = fields?.[field];
    return isRecord(declared)
      ? Object.entries(declared).flatMap(([name, spec]) =>
          typeof spec === "string" && OWN_NAME_SPEC.test(spec) ? [] : [name],
        )
      : [];
  });

const loadsUnnamedModule = (text: string): boolean => {
  if (PASSED_LOADER.test(text)) {
    return true;
  }
  for (const call of text.matchAll(LOADING_CALL)) {
    LITERAL_ARGUMENT.lastIndex = call.index + call[0].length;
    if (!LITERAL_ARGUMENT.test(text)) {
      return true;
    }
  }
  return false;
};

const specifierPattern = (names: ReadonlyArray<string>): RegExp => {
  const alternatives = names
    .toSorted((a, b) => b.length - a.length)
    .map((name) => name.replaceAll(REGEX_SYNTAX, String.raw`\$&`));
  return new RegExp(
    `["'\`](?<name>${alternatives.join("|")})(?<rest>[$\\\\?#%/][^"'\`\\s]*)?(?<end>["'\`]?)`,
    "g",
  );
};

const subpathOf = (rest: string, isClosed: boolean): string | undefined => {
  if (PATTERN_SYNTAX.test(rest)) {
    return "any";
  }
  if (!isClosed) {
    return undefined;
  }
  return UNSETTLED_SUBPATH.test(rest) ? "any" : `.${rest}`;
};

const importedSubpaths = (
  names: ReadonlyArray<string>,
  texts: ReadonlyArray<string>,
): ReadonlyMap<string, Subpaths> => {
  const found = new Map<string, Set<string> | "any">();
  if (names.length === 0) {
    return found;
  }
  const pattern = specifierPattern(names);
  for (const text of texts) {
    for (const { groups } of text.matchAll(pattern)) {
      const name = groups?.["name"] ?? "";
      const known = found.get(name) ?? new Set();
      const subpath = subpathOf(groups?.["rest"] ?? "", groups?.["end"] !== "");
      if (subpath === "any" || known === "any") {
        found.set(name, "any");
      } else if (subpath !== undefined) {
        found.set(name, known.add(subpath));
      }
    }
  }
  return found;
};

const matchesSubpath = (key: string, subpath: string): boolean => {
  const star = key.indexOf("*");
  if (star >= 0) {
    return subpath.startsWith(key.slice(0, star)) && subpath.endsWith(key.slice(star + 1));
  }
  return key === subpath || (key.endsWith("/") && subpath.startsWith(key));
};

const reachableExports = (exports: Schema.Json, subpaths: Subpaths): Schema.Json => {
  if (
    subpaths === "any" ||
    !isRecord(exports) ||
    Array.isArray(exports) ||
    !Object.keys(exports).every((key) => key.startsWith("."))
  ) {
    return exports;
  }
  const wanted = [...subpaths, ...JSX_SUBPATHS];
  return Object.fromEntries(
    Object.entries(exports).filter(([key]) =>
      wanted.some((subpath) => matchesSubpath(key, subpath)),
    ),
  );
};

const digestOfManifest = ({ raw, fields }: Manifest, subpaths: Subpaths): string => {
  if (fields === undefined) {
    return sha256(raw);
  }
  const entries = RESOLUTION_FIELDS.flatMap((field) => {
    const value = fields[field];
    return value === undefined
      ? []
      : [[field, field === "exports" ? reachableExports(value, subpaths) : value] as const];
  });
  return sha256(JSON.stringify(entries));
};

const union = (all: ReadonlyArray<Subpaths>): Subpaths => {
  const joined = new Set<string>();
  for (const subpaths of all) {
    if (subpaths === "any") {
      return "any";
    }
    for (const subpath of subpaths) {
      joined.add(subpath);
    }
  }
  return joined;
};

export const manifestDigests = ({
  manifests: paths,
  read,
  run,
  isRunKnown,
  installed,
}: ImportingFiles): ReadonlyMap<string, string> => {
  const manifests = paths.flatMap((path) => readManifest(path) ?? []);
  const runTexts = run.flatMap((path) => readText(path) ?? []);
  const isUnnamed =
    !isRunKnown || runTexts.length < run.length || runTexts.some(loadsUnnamedModule);
  const aliases = [...new Set(manifests.flatMap(aliasesIn))];
  const names = [...new Set([...manifests.flatMap((each) => nameOf(each) ?? []), ...aliases])];
  const texts = isUnnamed
    ? []
    : [
        ...read.flatMap((path) => readText(path) ?? []),
        ...runTexts,
        ...manifests.map(({ fields }) =>
          JSON.stringify([fields?.["imports"], fields?.["browser"]]),
        ),
      ];
  const imported = importedSubpaths(names, texts);
  const digests = new Map(paths.map((path) => [path, "missing"]));
  for (const manifest of manifests) {
    const name = nameOf(manifest);
    const isAny = isUnnamed || installed.has(dirname(manifest.path));
    const known = [...aliases, ...(name === undefined ? [] : [name])];
    const subpaths = isAny ? "any" : union(known.flatMap((each) => imported.get(each) ?? []));
    digests.set(manifest.path, digestOfManifest(manifest, subpaths));
  }
  return digests;
};
