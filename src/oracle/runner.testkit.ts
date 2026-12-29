import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Array, Function, Order, Record, Result, Schema, String } from "effect";
import { enginePath, oracleEngine } from "./engine/build.ts";
import type { FakeStart } from "./engine/engine.testkit.ts";
import { cacheIn, fakeBun } from "./engine/engine.testkit.ts";
import { NO_REMOTE_ENV } from "./remote-cache.testkit.ts";
import type { OracleIo, OracleRunResult, RunOracleOptions } from "./runner.ts";
import { runOracle } from "./runner.ts";

const STARSHIP_PACKAGE = resolve(import.meta.dir, "../..");

export const E2E_TIMEOUT_MS = 45_000;

type Scratch = {
  readonly make: () => string;
  readonly dispose: () => void;
};

export function scratchDirs(): Scratch {
  const dirs: Array<string> = [];
  return {
    make: () => {
      const dir = mkdtempSync(join(tmpdir(), "starship-oracle-run-"));
      dirs.push(dir);
      mkdirSync(join(dir, "tmp"));
      return dir;
    },
    dispose: () => {
      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

export const writeFiles: {
  (files: Readonly<Record<string, string>>): (dir: string) => void;
  (dir: string, files: Readonly<Record<string, string>>): void;
} = Function.dual(2, (dir: string, files: Readonly<Record<string, string>>): void => {
  for (const [file, content] of Record.toEntries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
});

export const fixturePackage: {
  (name: string, files: Readonly<Record<string, string>>): (dir: string) => string;
  (dir: string, name: string, files: Readonly<Record<string, string>>): string;
} = Function.dual(
  3,
  (dir: string, name: string, files: Readonly<Record<string, string>>): string => {
    mkdirSync(join(dir, "node_modules", "@stacbuild"), { recursive: true });
    symlinkSync(STARSHIP_PACKAGE, join(dir, "node_modules", "@stacbuild", "starship"), "dir");
    writeFileSync(
      join(dir, "package.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name,
          private: true,
          type: "module",
          devDependencies: { "@stacbuild/starship": "workspace:*" },
        }),
      ),
    );
    writeFiles(dir, files);
    return dir;
  },
);

type Captured = {
  readonly io: OracleIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
};

export function capture(onLine: (text: string) => void = () => undefined): Captured {
  const out: Array<string> = [];
  const err: Array<string> = [];
  return {
    io: {
      stdout: (text) => {
        out.push(text);
        onLine(text);
      },
      stderr: (text) => {
        err.push(text);
        onLine(text);
      },
    },
    stdout: () => Array.join(out, ""),
    stderr: () => Array.join(err, ""),
  };
}

type RunOptions = Omit<RunOracleOptions, "out" | "contexts" | "bun"> & {
  readonly contexts?: number;
};

const SHARED_ENGINE = join(STARSHIP_PACKAGE, "node_modules/.starship-oracle/test");
const ENGINE_SOURCES = new Bun.Glob("{src/{core,oracle}/**/*.ts,patches/*,bun.lock}");

let sharedEngine: Promise<Result.Result<string, string>> | undefined;

const engineSourcesHash = (): string => {
  const hash = new Bun.CryptoHasher("sha256");
  for (const file of Array.sort([...ENGINE_SOURCES.scanSync(STARSHIP_PACKAGE)], Order.String)) {
    if (!String.includes(".test")(file)) {
      hash.update(readFileSync(join(STARSHIP_PACKAGE, file)));
    }
  }
  return hash.digest("hex");
};

const buildSharedEngine = (): Promise<Result.Result<string, string>> => {
  const starship = join(SHARED_ENGINE, "node_modules", "@stacbuild", "starship");
  if (!existsSync(starship)) {
    mkdirSync(dirname(starship), { recursive: true });
    symlinkSync(STARSHIP_PACKAGE, starship, "dir");
  }
  writeFiles(SHARED_ENGINE, {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@fixture/engine",
        private: true,
      }),
    ),
    "bun.lock": engineSourcesHash(),
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": `import { Schema } from "effect";\nvoid Schema;\n${adultOracle()}`,
  });
  return oracleEngine({
    root: SHARED_ENGINE,
    cache: cacheIn(SHARED_ENGINE),
    bun: process.execPath,
    signals: { received: () => undefined, track: () => () => undefined },
    tell: () => undefined,
  });
};

const directoriesBetween = (root: string, dir: string): ReadonlyArray<string> =>
  dir === root || dir === dirname(dir) ? [dir] : [dir, ...directoriesBetween(root, dirname(dir))];

export const shareEngine: {
  (cwd: string): (root: string) => Promise<void>;
  (root: string, cwd: string): Promise<void>;
} = Function.dual(2, async (root: string, cwd: string): Promise<void> => {
  sharedEngine ??= buildSharedEngine();
  const built = Result.getOrThrow(await sharedEngine);
  const cache = cacheIn(root);
  for (const dir of directoriesBetween(root, cwd)) {
    if (!existsSync(join(dir, "package.json"))) {
      continue;
    }
    const engine = await enginePath(dir, cache);
    if (!existsSync(engine)) {
      const engineDir = dirname(engine);
      mkdirSync(dirname(engineDir), { recursive: true });
      symlinkSync(dirname(built), engineDir, "dir");
    }
  }
});

export const testEnv = (root: string) => ({
  ...NO_REMOTE_ENV,
  CI: "",
  STARSHIP_CACHE_DIR: join(root, "cache"),
});

export const run: {
  (arg1: RunOptions & { readonly fake?: FakeStart }): (root: string) => Promise<OracleRunResult>;
  (root: string, arg1: RunOptions & { readonly fake?: FakeStart }): Promise<OracleRunResult>;
} = Function.dual(
  2,
  async (
    root: string,
    { fake, ...options }: RunOptions & { readonly fake?: FakeStart },
  ): Promise<OracleRunResult> => {
    if (fake === undefined) {
      await shareEngine(root, options.cwd);
    }
    return runOracle({
      contexts: 2,
      ...options,
      bun: fake === undefined ? process.execPath : fakeBun(root, fake),
      out: join(root, "out"),
      env: { ...testEnv(root), TMPDIR: join(root, "tmp"), ...options.env },
    });
  },
);

export const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

export const ADULT = lines(
  "export function isAdult(age: number): boolean {",
  "  return age >= 18;",
  "}",
);

type AdultOracleOptions = {
  readonly minorAge?: number;
  readonly corrupt?: string;
  readonly id?: string;
  readonly namespace?: boolean;
  readonly owns?: string;
};

export function adultOracle(options: AdultOracleOptions = {}): string {
  const id = options.id ?? "adult-at-eighteen";
  const call = options.namespace === true ? "O.oracleProperty" : "oracleProperty";
  return lines(
    options.namespace === true
      ? 'import * as O from "@stacbuild/starship/oracle";'
      : 'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
    options.namespace === true ? "const { differs, fc, pass } = O;" : "",
    'import { isAdult } from "./adult.ts";',
    "",
    `${call}({`,
    `  id: "${id}",`,
    "  law: {",
    '    statement: "For every whole age, isAdult is true exactly when the age is at least 18.",',
    '    authority: "Fixture contract.",',
    '    limits: "Whole ages from 0 to 120.",',
    "  },",
    `  owns: ["${options.owns ?? "src/adult.ts#isAdult"}"],`,
    "  model: (age: number) => age >= 18,",
    '  reached: (age: number) => [age < 18 ? "minor" : "adult"],',
    "  histories: {",
    "    arbitrary: fc.integer({ min: 0, max: 120 }),",
    "    runs: 50,",
    "    fixedSeeds: [1],",
    '    states: ["minor", "adult"],',
    "    constructed: [",
    `      { name: "last minor year", enters: ["minor"], build: () => ${options.minorAge ?? 17} },`,
    '      { name: "first adult year", enters: ["adult"], build: () => 18 },',
    "    ],",
    "  },",
    "  driver: (age, observe) => {",
    '    observe("adult", isAdult(age));',
    "  },",
    "  check: (_age, observations, expected) =>",
    `    differs("adult", "${id}", observations[0]?.value, expected) ?? pass,`,
    "  calibrations: [",
    "    {",
    '      name: "flipped answer",',
    `      law: "${id}",`,
    '      history: { constructed: "first adult year" },',
    `      corrupt: (trace) => trace.map((o) => ({ ...o, value: ${options.corrupt ?? "!o.value"} })),`,
    "    },",
    "  ],",
    "});",
  );
}

export function neverCalledOracle(): string {
  const body = String.split(adultOracle({ id: "never-called" }), "\n");
  return lines(
    ...Array.filter(body, (line) => String.startsWith("import")(line)),
    "const declare = () => {",
    ...Array.filter(body, (line) => !String.startsWith("import")(line)),
    "};",
    "if (Date.now() < 0) {",
    "  declare();",
    "}",
  );
}

export const CLAMP = lines(
  "export function clamp(value: number, low: number, high: number): number {",
  "  if (value < low) {",
  "    return low;",
  "  }",
  "  if (value > high) {",
  "    return high;",
  "  }",
  "  return value;",
  "}",
);

export function clampOracle(owns = "src/clamp.ts#clamp"): string {
  return lines(
    'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
    'import { clamp } from "./clamp.ts";',
    "",
    "type History = { readonly value: number; readonly low: number; readonly span: number };",
    "type Plan = { readonly value: number; readonly low: number; readonly high: number };",
    "",
    "oracleProperty({",
    '  id: "clamp-range",',
    "  law: {",
    '    statement: "For every value and ordered bounds, clamp returns the nearest bound outside them and the value inside them.",',
    '    authority: "Fixture contract.",',
    '    limits: "Safe integers only.",',
    "  },",
    `  owns: ["${owns}"],`,
    "  resolve: (h: History): Plan => ({ value: h.value, low: h.low, high: h.low + h.span }),",
    "  model: (p) => (p.value < p.low ? p.low : p.value > p.high ? p.high : p.value),",
    '  reached: (p) => [p.value < p.low ? "below" : p.value > p.high ? "above" : "inside"],',
    "  histories: {",
    "    arbitrary: fc.record({",
    "      value: fc.integer({ min: -1000, max: 1000 }),",
    "      low: fc.integer({ min: -100, max: 100 }),",
    "      span: fc.integer({ min: 0, max: 100 }),",
    "    }),",
    "    runs: 100,",
    "    fixedSeeds: [1],",
    '    states: ["below", "inside", "above"],',
    "    constructed: [",
    '      { name: "below", enters: ["below"], build: (h): History => ({ ...h, value: h.low - 1 }) },',
    '      { name: "above", enters: ["above"], build: (h): History => ({ ...h, value: h.low + h.span + 1 }) },',
    '      { name: "at low", enters: ["inside"], build: (h): History => ({ ...h, value: h.low }) },',
    "    ],",
    "  },",
    "  driver: (p, observe) => {",
    '    observe("result", clamp(p.value, p.low, p.high));',
    "  },",
    "  check: (_p, observations, expected) =>",
    '    differs("result", "clamp-range", observations[0]?.value, expected) ?? pass,',
    "  calibrations: [",
    "    {",
    '      name: "off by one",',
    '      law: "clamp-range",',
    '      history: { constructed: "below" },',
    "      corrupt: (trace) => trace.map((o) => ({ ...o, value: Number(o.value) + 1 })),",
    "    },",
    "  ],",
    "});",
  );
}

export const BUN_STYLE_TEST = lines(
  'import { expect, test } from "bun:test";',
  'import { isAdult } from "./adult.ts";',
  'test("an ordinary test the oracle run never loads", () => {',
  "  expect(isAdult(30)).toBe(true);",
  "});",
);
