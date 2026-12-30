import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Record, Result, Schema, String } from "effect";
import { buildEngine, builtEngineFile, isEngineFile } from "./build-engine.ts";
import { buildFramework } from "./build-framework.ts";

const ROOT = join(import.meta.dir, "..");
const SHARED_DEPENDENCIES: ReadonlySet<string> = new Set(["effect"]);
const DIST = join(ROOT, "dist");
const ASSETS: ReadonlyArray<string> = ["skills", "templates", "schemas", "tsconfig", "docs"];
const CODE = /\.(?:ts|mjs)$/;
const BUNDLED_WITH_FRAMEWORK = /^oracle\/(?:engine|tanstack-oracles)\//;
const METADATA: ReadonlyArray<string> = [
  "description",
  "keywords",
  "homepage",
  "bugs",
  "license",
  "author",
  "repository",
  "engines",
];

const Targets = Schema.Record(Schema.String, Schema.String);
const ExportTarget = Schema.Union([Schema.String, Targets]);
type ExportTarget = typeof ExportTarget.Type;
const SourceManifest = Schema.Struct({ exports: Targets, bin: Targets, dependencies: Targets });
const BuiltManifest = Schema.Struct({
  exports: Schema.Record(Schema.String, ExportTarget),
  files: Schema.Array(Schema.String),
});
const Manifest = Schema.Record(Schema.String, Schema.Json);

const sourceJson = readFileSync(join(ROOT, "package.json"), "utf8");
const source = Result.getOrThrow(
  Schema.decodeResult(Schema.fromJsonString(SourceManifest))(sourceJson),
);
const sourceFields = Result.getOrThrow(
  Schema.decodeResult(Schema.fromJsonString(Manifest))(sourceJson),
);
const metadata = Record.fromEntries(
  Array.flatMap(METADATA, (field) => {
    const value = sourceFields[field];
    return value === undefined ? [] : [[field, value]];
  }),
);
const code = Array.filter(
  [...new Set([...Record.values(source.exports), ...Record.values(source.bin)])],
  (target) => CODE.test(target),
);
const entries = Array.flatMap(code, (target) => (isEngineFile(target) ? [] : [join(ROOT, target)]));

rmSync(DIST, { recursive: true, force: true });
const build = Bun.spawnSync(
  [
    process.execPath,
    "build",
    "--library",
    "--splitting",
    "--target=bun",
    "--chunk-naming=chunks/[name]-[hash].[ext]",
    "--external=@tanstack/oracles",
    `--outdir=${DIST}`,
    ...entries,
  ],
  { cwd: ROOT, stdout: "ignore", stderr: "inherit" },
);
if (build.exitCode !== 0) {
  process.stderr.write(`✗ build: bun build --library exited ${build.exitCode}\n`);
  process.exit(1);
}

const engineFiles = await buildEngine(Array.filter(code, isEngineFile), DIST);
const frameworkFiles = buildFramework(ROOT, DIST);

const transpiler = new Bun.Transpiler({ loader: "js" });
const unshipped = Array.filter(
  [...new Bun.Glob("**/*.js").scanSync(DIST)],
  (file) =>
    !BUNDLED_WITH_FRAMEWORK.test(file) &&
    Array.some(
      transpiler.scanImports(String.replace(/^#!.*/, "")(readFileSync(join(DIST, file), "utf8"))),
      ({ path }) => String.startsWith("@tanstack/oracles")(path),
    ),
);
if (unshipped.length > 0) {
  process.stderr.write(
    `✗ build: ${Array.join(unshipped, ", ")} imports @tanstack/oracles, which users do not install\n`,
  );
  process.exit(1);
}

for (const asset of ASSETS) {
  cpSync(join(ROOT, asset), join(DIST, asset), { recursive: true });
}

const generated = readFileSync(join(DIST, "package.json"), "utf8");
const built = Result.getOrThrow(
  Schema.decodeResult(Schema.fromJsonString(BuiltManifest))(generated),
);
const exports: Record<string, ExportTarget> = {};
const missing: Array<string> = [];
for (const [subpath, target] of Record.toEntries(source.exports)) {
  const published = isEngineFile(target)
    ? builtEngineFile(target)
    : CODE.test(target)
      ? built.exports[subpath]
      : target;
  if (
    published === undefined ||
    (typeof published === "string" && !existsSync(join(DIST, published)))
  ) {
    missing.push(subpath);
  } else {
    exports[subpath] = published;
  }
}
if (missing.length > 0) {
  process.stderr.write(`✗ build: dist/ has no target for export(s) ${Array.join(missing, ", ")}\n`);
  process.exit(1);
}

const dependencies = Record.fromEntries(
  Array.map(Record.toEntries(source.dependencies), ([name, version]) => [
    name,
    SHARED_DEPENDENCIES.has(name) ? `^${version}` : version,
  ]),
);

const manifest = Result.getOrThrow(Schema.decodeResult(Schema.fromJsonString(Manifest))(generated));
writeFileSync(
  join(DIST, "package.json"),
  `${Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))({
      ...manifest,
      ...metadata,
      dependencies,
      exports,
      files: [...built.files, ...engineFiles, ...frameworkFiles, ...ASSETS],
    }),
  )}\n`,
);
process.stdout.write(
  `✓ build: dist/ with ${Record.keys(exports).length} export(s) and ${Record.keys(source.bin).length} bin(s)\n`,
);
