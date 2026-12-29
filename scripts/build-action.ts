import { Array, Option, Order, Record, String } from "effect";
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
  const name = String.slice(
    Option.getOrElse(String.lastIndexOf(MODULES)(dir), () => -1) + MODULES.length,
  )(dir);
  const file = Option.getOrUndefined(
    Array.findFirst(readdirSync(join(ROOT, dir)), (entry) => LICENSE_FILE.test(entry)),
  );
  const text =
    file === undefined
      ? "No license file."
      : String.trim(readFileSync(join(ROOT, dir, file), "utf8"));
  return `${name}\n\n${String.replaceAll(TRAILING_SPACE, "")(text)}\n`;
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
    Array.flatMap(Record.keys(built.metafile.inputs), (input) => {
      const match = PACKAGE_DIR.exec(input)?.[1];
      return match === undefined ? [] : [match];
    }),
  );
  const licenses = Array.sort([...new Set(Array.map([...packages], licenseOf))], Order.String);
  return [
    ["index.mjs", await output.text()],
    ["licenses.txt", Array.join(licenses, `\n${String.repeat(80)("-")}\n\n`)],
  ];
}

const files = await render();
if (process.argv.includes("--check")) {
  const stale = Array.filter(files, ([file, content]) => {
    const path = join(BUNDLE, file);
    return !existsSync(path) || readFileSync(path, "utf8") !== content;
  });
  process.stdout.write(
    stale.length === 0
      ? "✓ actions/oracle-cache/bundle is current\n"
      : `✗ stale: ${Array.join(
          Array.map(stale, ([file]) => file),
          ", ",
        )}; run \`bun run build:action\`\n`,
  );
  process.exitCode = stale.length === 0 ? 0 : 1;
} else {
  mkdirSync(BUNDLE, { recursive: true });
  for (const [file, content] of files) {
    writeFileSync(join(BUNDLE, file), content);
  }
  process.stdout.write("✓ wrote actions/oracle-cache/bundle\n");
}
