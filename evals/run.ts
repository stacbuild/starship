import { Array, Option, Order, Result, Schema, String } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Gate } from "./gates.ts";
import { grade } from "./gates.ts";
import type { Tree } from "./source.ts";
import { readTree } from "./source.ts";
import type { Run } from "./workspace.ts";
import { makeScratch, openWorkspace, packStarship, tail, toJson } from "./workspace.ts";

const FIXTURES = join(import.meta.dir, "m3");

const USAGE = `Usage: bun evals/run.ts <command>

Commands:
  baseline [--fixture <name>] [--starship-dist <path>] [--keep-tmp] [--json]
      Copy each fixture to /tmp, install the built Starship, and report bun test, tsc, starship check,
      and starship oracle. Exit 0 when bun test and tsc pass on every fixture.
  grade --fixture <name> --dir <candidate-dir> [--starship-dist <path>] [--keep-tmp] [--json]
      Compare a candidate with its fixture and print PASS or FAIL per gate. Exit 0 when all gates pass.

Options:
  --fixture <name>         A directory of evals/m3, or its number, such as 02
  --starship-dist <path>   The built package (default dist/, built when it is missing)
  --keep-tmp               Keep the temporary workspaces and print their path
  --json                   Print one JSON report
`;

const OracleReport = Schema.Struct({
  packages: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      status: Schema.String,
      mutants: Schema.Finite,
      killed: Schema.Finite,
      gaps: Schema.Array(Schema.Unknown),
      problems: Schema.Array(Schema.String),
    }),
  ),
});

type Finding = {
  readonly step: string;
  readonly count: number;
  readonly rule: string;
  readonly places: string;
};

type Baseline = {
  readonly fixture: string;
  readonly green: boolean;
  readonly runs: ReadonlyArray<{ readonly command: string; readonly exitCode: number }>;
  readonly findings: ReadonlyArray<Finding>;
  readonly oracles: ReadonlyArray<string>;
  readonly failures: ReadonlyArray<string>;
};

type Options = {
  readonly fixture?: string | undefined;
  readonly dir?: string | undefined;
  readonly "starship-dist"?: string | undefined;
  readonly "keep-tmp"?: boolean | undefined;
  readonly json?: boolean | undefined;
};

function fixtureNames(): ReadonlyArray<string> {
  return Array.sort(
    Array.flatMap(readdirSync(FIXTURES, { withFileTypes: true }), (entry) =>
      entry.isDirectory() ? [entry.name] : [],
    ),
    Order.String,
  );
}

function fixtureNamed(name: string): string {
  const names = fixtureNames();
  const found = Array.findFirst(
    names,
    (entry) => entry === name || String.startsWith(`${name}-`)(entry),
  );
  return Option.getOrThrowWith(
    found,
    () => new Error(`unknown fixture ${name}; use one of ${Array.join(names, ", ")}`),
  );
}

function findingsOf(summary: string): ReadonlyArray<Finding> {
  const findings: Array<Finding> = [];
  let step = "";
  for (const line of String.split(summary, "\n")) {
    const section = /^[✓✗!-] (?<step>[^:]+):/.exec(line)?.groups?.["step"];
    const row = /^ {2,}(?<count>\d+) {2}(?<rule>\S+) {2}(?<places>.+)$/.exec(line)?.groups;
    if (section !== undefined) {
      step = section;
    } else if (String.startsWith("Workspaces with findings")(line)) {
      break;
    } else if (row !== undefined) {
      findings.push({
        step,
        count: Number(row["count"]),
        rule: row["rule"] ?? "",
        places: row["places"] ?? "",
      });
    }
  }
  return findings;
}

function oracleLines(run: Run): ReadonlyArray<string> {
  return Result.match(Schema.decodeResult(Schema.fromJsonString(OracleReport))(run.stdout), {
    onFailure: () => [`starship oracle printed no report: ${tail(run)}`],
    onSuccess: ({ packages }) =>
      Array.flatMap(packages, ({ name, status, mutants, killed, gaps, problems }) =>
        status === "skipped"
          ? []
          : [
              `${name ?? "?"} ${status}: ${mutants} mutant(s), ${killed} killed, ${gaps.length} gap(s)`,
              ...Array.map(problems, (problem) => `${name ?? "?"} ${problem}`),
            ],
      ),
  });
}

async function measure(
  fixture: string,
  tree: Tree,
  scratch: string,
  tarball: string,
): Promise<Baseline> {
  const workspace = await openWorkspace({ tree, scratch, name: fixture, tarball });
  const [test, types] = await Promise.all([
    workspace.run(["bun", "test"]),
    workspace.run(["tsc", "--noEmit"]),
  ]);
  const checked = await workspace.run(["starship", "check", "--summary", "--keep-going"]);
  const oracle = await workspace.run(["starship", "oracle", "--json"]);
  return {
    fixture,
    green: test.exitCode === 0 && types.exitCode === 0,
    runs: Array.map([test, types, checked, oracle], ({ command, exitCode }) => ({
      command,
      exitCode,
    })),
    findings: findingsOf(checked.stdout),
    oracles: oracleLines(oracle),
    failures: Array.flatMap([test, types], (run) =>
      run.exitCode === 0 ? [] : [`${run.command} exited ${run.exitCode}\n${tail(run)}`],
    ),
  };
}

function baselineText(results: ReadonlyArray<Baseline>): string {
  const rows = [
    ["fixture", "bun test", "tsc", "starship check", "starship oracle", "findings"],
    ...Array.map(results, ({ fixture, runs, findings }) => [
      fixture,
      ...Array.map(runs, ({ exitCode }) => `exit ${exitCode}`),
      `${Array.reduce(findings, 0, (total, { count }) => total + count)}`,
    ]),
  ];
  const widths = Array.map(rows[0] ?? [], (_, column) =>
    Math.max(...Array.map(rows, (row) => (row[column] ?? "").length)),
  );
  const table = Array.map(rows, (row) =>
    String.trimEnd(
      Array.join(
        Array.map(row, (cell, column) => String.padEnd(widths[column] ?? 0)(cell)),
        "  ",
      ),
    ),
  );
  const details = Array.flatMap(results, ({ fixture, findings, oracles, failures }) => [
    "",
    fixture,
    ...Array.map(
      findings,
      ({ step, count, rule, places }) => `  ${step}: ${count} ${rule} (${places})`,
    ),
    ...Array.map(oracles, (line) => `  oracle: ${line}`),
    ...Array.map(failures, (line) => `  baseline failed: ${line}`),
  ]);
  return Array.join([...table, ...details], "\n");
}

function gateText(fixture: string, gates: ReadonlyArray<Gate>): string {
  const lines = Array.flatMap(gates, ({ gate, title, passed, checks }) => [
    `${passed ? "PASS" : "FAIL"} gate ${gate}: ${title}`,
    ...Array.flatMap(checks, ({ name, failures }) => [
      `  ${failures.length === 0 ? "✓" : "✗"} ${name}`,
      ...Array.map(failures, (failure) => `      ${String.replaceAll("\n", "\n      ")(failure)}`),
    ]),
  ]);
  const passed = Array.filter(gates, (gate) => gate.passed).length;
  return Array.join(
    [
      ...lines,
      "",
      `${passed === gates.length ? "PASS" : "FAIL"} ${fixture}: ${passed} of ${gates.length} gates passed`,
    ],
    "\n",
  );
}

async function runBaseline(options: Options): Promise<number> {
  const names = options.fixture === undefined ? fixtureNames() : [fixtureNamed(options.fixture)];
  const scratch = makeScratch({ command: "baseline", keep: options["keep-tmp"] === true });
  const { dist, tarball } = await packStarship({ scratch, distPath: options["starship-dist"] });
  const results = await Promise.all(
    Array.map(names, (name) => measure(name, readTree(join(FIXTURES, name)), scratch, tarball)),
  );
  process.stdout.write(
    `${options.json === true ? toJson({ dist, results }) : baselineText(results)}\n`,
  );
  if (options["keep-tmp"] === true) {
    process.stderr.write(`kept ${scratch}\n`);
  }
  return Array.every(results, ({ green }) => green) ? 0 : 1;
}

async function runGrade(options: Options): Promise<number> {
  if (options.fixture === undefined || options.dir === undefined) {
    throw new Error("grade needs --fixture <name> and --dir <candidate-dir>");
  }
  const fixture = fixtureNamed(options.fixture);
  const dir = resolve(options.dir);
  if (!existsSync(dir)) {
    throw new Error(`--dir ${options.dir} does not exist`);
  }
  const candidate = readTree(dir);
  const scratch = makeScratch({ command: "grade", keep: options["keep-tmp"] === true });
  const gates = await grade({
    fixture,
    trees: { pristine: readTree(join(FIXTURES, fixture)), candidate },
    open: async () => {
      const { tarball } = await packStarship({ scratch, distPath: options["starship-dist"] });
      return openWorkspace({ tree: candidate, scratch, name: fixture, tarball });
    },
  });
  const passed = Array.every(gates, (gate) => gate.passed);
  process.stdout.write(
    `${options.json === true ? toJson({ fixture, dir, passed, gates }) : gateText(fixture, gates)}\n`,
  );
  if (options["keep-tmp"] === true) {
    process.stderr.write(`kept ${scratch}\n`);
  }
  return passed ? 0 : 1;
}

async function main(args: ReadonlyArray<string>): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      fixture: { type: "string" },
      dir: { type: "string" },
      "starship-dist": { type: "string" },
      "keep-tmp": { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...extra] = positionals;
  if (values.help === true) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (extra.length > 0 || (command !== "baseline" && command !== "grade")) {
    process.stderr.write(USAGE);
    return 2;
  }
  return command === "baseline" ? runBaseline(values) : runGrade(values);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `evals: ${error instanceof Error ? error.message : globalThis.String(error)}\n`,
  );
  process.exitCode = 2;
}
