import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Schema } from "effect";
import { oracleGapsEnv } from "./runner.ts";
import { scratchDirs, writeFiles } from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(scratch.dispose);

const INPUTS = new URL(
  "oracle-gaps/inputs.mjs",
  import.meta.resolve("@tanstack/oracles/package.json"),
).href;

const SESSION = `
import fs, { readFileSync } from "node:fs";
import { watchReads } from ${JSON.stringify(INPUTS)};

const [, , kernel, settings] = process.argv;
const recorded = [];
watchReads((key) => recorded.push(key));
const texts = [kernel, settings].flatMap((path) =>
  [fs.readFileSync, readFileSync].map((read) => {
    try {
      return read(path, "utf8");
    } catch (error) {
      return error.code;
    }
  }),
);
process.stdout.write(JSON.stringify({ recorded, texts }));
`;

const Session = Schema.Struct({
  recorded: Schema.Array(Schema.String),
  texts: Schema.Array(Schema.String),
});

const parseSession = Schema.decodeUnknownSync(Schema.fromJsonString(Session));

function recordedReads(entry: string) {
  const root = scratch.make();
  const settings = join(root, "settings.json");
  writeFiles(root, { [entry]: SESSION, "settings.json": "{}" });
  const { stdout, stderr } = Bun.spawnSync(["node", join(root, entry), "/proc/version", settings], {
    env: oracleGapsEnv(process.env),
  });
  expect(stderr.toString()).toBe("");
  const { recorded, texts } = parseSession(stdout.toString());
  return {
    kernel: recorded.includes("fs:/proc/version"),
    settings: recorded.includes(`fs:${settings}`),
    texts,
  };
}

const kernelText = await Bun.file("/proc/version")
  .text()
  .catch(() => "ENOENT");

const texts = [kernelText, kernelText, "{}", "{}"];

describe("the Node hook of a gap check", () => {
  test.each(["oracle-gaps/index.mjs", "oracle-gaps/daemon.mjs"])(
    "keeps the kernel version, and only that file, out of the evidence key of %s",
    (entry) => {
      expect(recordedReads(entry)).toEqual({ kernel: false, settings: true, texts });
    },
  );

  test("leaves the reads of every other process recorded", () => {
    expect(recordedReads("worker/index.mjs")).toEqual({ kernel: true, settings: true, texts });
  });
});
