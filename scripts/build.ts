import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { buildEngine, builtEngineFile, isEngineFile } from "./build-engine.ts";
import { buildFramework } from "./build-framework.ts";

const ROOT = join(import.meta.dir, "..");
const SHARED_DEPENDENCIES: ReadonlySet<string> = new Set(["effect"]);
const DIST = join(ROOT, "dist");
const ASSETS: ReadonlyArray<string> = ["skills", "templates", "schemas", "tsconfig", "docs"];
const CODE = /\.(?:ts|mjs)$/;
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
const source = Schema.decodeSync(Schema.fromJsonString(SourceManifest))(sourceJson);
const sourceFields = Schema.decodeSync(Schema.fromJsonString(Manifest))(sourceJson);
const metadata = Object.fromEntries(
  METADATA.flatMap((field) => {
    const value = sourceFields[field];
    return value === undefined ? [] : [[field, value]];
  }),
);
const code = [...new Set([...Object.values(source.exports), ...Object.values(source.bin)])].filter(
  (target) => CODE.test(target),
);
const entries = code.flatMap((target) => (isEngineFile(target) ? [] : [join(ROOT, target)]));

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

const engineFiles = await buildEngine(code.filter(isEngineFile), DIST);
const frameworkFiles = buildFramework(ROOT, DIST);

for (const asset of ASSETS) {
  cpSync(join(ROOT, asset), join(DIST, asset), { recursive: true });
}

const generated = readFileSync(join(DIST, "package.json"), "utf8");
const built = Schema.decodeSync(Schema.fromJsonString(BuiltManifest))(generated);
const exports: Record<string, ExportTarget> = {};
const missing: Array<string> = [];
for (const [subpath, target] of Object.entries(source.exports)) {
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
  process.stderr.write(`✗ build: dist/ has no target for export(s) ${missing.join(", ")}\n`);
  process.exit(1);
}

const dependencies = Object.fromEntries(
  Object.entries(source.dependencies).map(([name, version]) => [
    name,
    SHARED_DEPENDENCIES.has(name) ? `^${version}` : version,
  ]),
);

const manifest = Schema.decodeSync(Schema.fromJsonString(Manifest))(generated);
writeFileSync(
  join(DIST, "package.json"),
  `${JSON.stringify(
    {
      ...manifest,
      ...metadata,
      dependencies,
      exports,
      files: [...built.files, ...engineFiles, ...frameworkFiles, ...ASSETS],
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(
  `✓ build: dist/ with ${Object.keys(exports).length} export(s) and ${Object.keys(source.bin).length} bin(s)\n`,
);
