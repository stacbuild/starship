import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const ACTION = join(ROOT, "actions/oracle-cache");
const BUNDLE = join(ACTION, "bundle");
const PACKAGE_DIR = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//;
const MODULES = "node_modules/";
const LICENSE_FILE = /^licen[cs]e/i;
const TRAILING_SPACE = /[\t \r]+$/gm;

function licenseOf(dir: string): string {
  const name = dir.slice(dir.lastIndexOf(MODULES) + MODULES.length);
  const file = readdirSync(join(ROOT, dir)).find((entry) => LICENSE_FILE.test(entry));
  const text =
    file === undefined ? "No license file." : readFileSync(join(ROOT, dir, file), "utf8").trim();
  return `${name}\n\n${text.replaceAll(TRAILING_SPACE, "")}\n`;
}

async function render(): Promise<ReadonlyArray<readonly [file: string, content: string]>> {
  const built = await Bun.build({
    entrypoints: [join(ACTION, "github.ts")],
    root: ROOT,
    target: "node",
    format: "esm",
    minify: true,
    metafile: true,
  });
  const [output] = built.outputs;
  if (output === undefined || built.metafile === undefined) {
    throw new Error("bun build wrote no bundle for actions/oracle-cache/github.ts");
  }
  const packages = new Set(
    Object.keys(built.metafile.inputs).flatMap((input) => PACKAGE_DIR.exec(input)?.[1] ?? []),
  );
  const licenses = [...new Set([...packages].map(licenseOf))].toSorted();
  return [
    ["index.mjs", await output.text()],
    ["licenses.txt", licenses.join(`\n${"-".repeat(80)}\n\n`)],
  ];
}

const files = await render();
if (process.argv.includes("--check")) {
  const stale = files.filter(([file, content]) => {
    const path = join(BUNDLE, file);
    return !existsSync(path) || readFileSync(path, "utf8") !== content;
  });
  process.stdout.write(
    stale.length === 0
      ? "✓ actions/oracle-cache/bundle is current\n"
      : `✗ stale: ${stale.map(([file]) => file).join(", ")}; run \`bun run build:action\`\n`,
  );
  process.exitCode = stale.length === 0 ? 0 : 1;
} else {
  mkdirSync(BUNDLE, { recursive: true });
  for (const [file, content] of files) {
    writeFileSync(join(BUNDLE, file), content);
  }
  process.stdout.write("✓ wrote actions/oracle-cache/bundle\n");
}
