import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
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

const isJsonObject = (value: unknown): value is Readonly<Record<string, Schema.Json>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
  Array.flatMap(DEPENDENCY_FIELDS, (field) => {
    const declared = fields?.[field];
    return declared !== undefined && isJsonObject(declared)
      ? Array.flatMap(Record.toEntries(declared), ([name, spec]) =>
          typeof spec === "string" && OWN_NAME_SPEC.test(spec) ? [] : [name],
        )
      : [];
  });

const loadsUnnamedModule = (text: string): boolean => {
  if (PASSED_LOADER.test(text)) {
    return true;
  }
  for (const call of String.matchAll(LOADING_CALL)(text)) {
    LITERAL_ARGUMENT.lastIndex = (call.index ?? 0) + call[0].length;
    if (!LITERAL_ARGUMENT.test(text)) {
      return true;
    }
  }
  return false;
};

const specifierPattern = (names: ReadonlyArray<string>): RegExp => {
  const alternatives = Array.map(
    Array.sort(
      names,
      Order.make<string>((a, b) => {
        const diff = b.length - a.length;
        return diff < 0 ? -1 : diff > 0 ? 1 : 0;
      }),
    ),
    (name) => String.replaceAll(REGEX_SYNTAX, globalThis.String.raw`\$&`)(name),
  );
  return new RegExp(
    `["'\`](?<name>${Array.join(alternatives, "|")})(?<rest>[$\\\\?#%/][^"'\`\\s]*)?(?<end>["'\`]?)`,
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
    for (const { groups } of String.matchAll(pattern)(text)) {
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
  const star = Option.getOrElse(String.indexOf("*")(key), () => -1);
  if (star >= 0) {
    return (
      String.startsWith(String.slice(0, star)(key))(subpath) &&
      String.endsWith(String.slice(star + 1)(key))(subpath)
    );
  }
  return key === subpath || (String.endsWith("/")(key) && String.startsWith(key)(subpath));
};

const reachableExports = (exports: Schema.Json, subpaths: Subpaths): Schema.Json => {
  const raw: unknown = exports;
  if (
    subpaths === "any" ||
    !isJsonObject(raw) ||
    !Array.every(Record.keys(raw), (key) => String.startsWith(".")(key))
  ) {
    return exports;
  }
  const wanted = [...subpaths, ...JSX_SUBPATHS];
  return Record.fromEntries(
    Array.filter(Record.toEntries(raw), ([key]) =>
      Array.some(wanted, (subpath) => matchesSubpath(key, subpath)),
    ),
  );
};

const digestOfManifest = ({ raw, fields }: Manifest, subpaths: Subpaths): string => {
  if (fields === undefined) {
    return sha256(raw);
  }
  const entries = Array.flatMap(RESOLUTION_FIELDS, (field) => {
    const value = fields[field];
    return value === undefined
      ? []
      : [[field, field === "exports" ? reachableExports(value, subpaths) : value] as const];
  });
  return Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(entries).pipe(
    Result.getOrThrow,
    sha256,
  );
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
  const manifests = Array.flatMap(paths, (path) => {
    const manifest = readManifest(path);
    return manifest === undefined ? [] : [manifest];
  });
  const runTexts = Array.flatMap(run, (path) => {
    const text = readText(path);
    return text === undefined ? [] : [text];
  });
  const isUnnamed =
    !isRunKnown || runTexts.length < run.length || Array.some(runTexts, loadsUnnamedModule);
  const aliases = [...new Set(Array.flatMap(manifests, aliasesIn))];
  const names = [
    ...new Set([
      ...Array.flatMap(manifests, (each) => {
        const name = nameOf(each);
        return name === undefined ? [] : [name];
      }),
      ...aliases,
    ]),
  ];
  const texts = isUnnamed
    ? []
    : [
        ...Array.flatMap(read, (path) => {
          const text = readText(path);
          return text === undefined ? [] : [text];
        }),
        ...runTexts,
        ...Array.map(manifests, ({ fields }) =>
          Result.getOrThrow(
            Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([
              fields?.["imports"],
              fields?.["browser"],
            ]),
          ),
        ),
      ];
  const imported = importedSubpaths(names, texts);
  const digests = new Map(Array.map(paths, (path) => [path, "missing"]));
  for (const manifest of manifests) {
    const name = nameOf(manifest);
    const isAny = isUnnamed || installed.has(dirname(manifest.path));
    const known = [...aliases, ...(name === undefined ? [] : [name])];
    const subpaths = isAny
      ? "any"
      : union(
          Array.flatMap(known, (each) => {
            const found = imported.get(each);
            return found === undefined ? [] : [found];
          }),
        );
    digests.set(manifest.path, digestOfManifest(manifest, subpaths));
  }
  return digests;
};
