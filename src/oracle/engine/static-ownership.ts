import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { declarationsIn, nameMutants } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import { parseArgs } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { ownership } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { Program } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { instrument } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import type { InstrumentingCompiler, Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import type { FullCompiler } from "@tanstack/oracles/oracle-gaps/typescript";
import { Array, Order, Result, Schema } from "effect";
import { tanstackDirectory } from "./engine-files.ts";
import { stackOf } from "./error-text.ts";
import type { OwnershipAnswer, OwnershipQuestion } from "./ownership-answers.ts";
import { OwnershipAnswers, OwnershipQuestions } from "./ownership-answers.ts";
import { ownersProgram } from "./owners-program.ts";
import type { OwnersRequest } from "./owners-request.ts";
import { ownersRequest } from "./owners-request.ts";
import { isRefusal } from "./refusals.ts";

type Compiler = FullCompiler & InstrumentingCompiler;

type Reading =
  | {
      readonly kind: "read";
      readonly judged: ReadonlyArray<string>;
      readonly request: OwnersRequest;
    }
  | { readonly kind: "ended"; readonly answer: OwnershipAnswer };

const LIBRARY = "dist/typescript/lib/typescript.cjs";
const STDIN = 0;

const isCompiler = (value: unknown): value is Compiler =>
  typeof value === "object" && value !== null && "createProgram" in value;

const loadCompiler = (): Compiler => {
  const path = join(tanstackDirectory(), LIBRARY);
  const loaded: unknown = createRequire(import.meta.url)(path);
  if (!isCompiler(loaded)) {
    throw new Error(`${path} is not the TypeScript that this check knows`);
  }
  return loaded;
};

const typescript = loadCompiler();

const endedBy = (error: unknown): OwnershipAnswer =>
  isRefusal(error)
    ? { kind: "refused", cause: error.message, fix: error.fix }
    : { kind: "failed", error: stackOf(error) };

const read = ({ directory, oracleFiles, sources }: OwnershipQuestion): Reading => {
  try {
    const options = parseArgs(
      ["--package", directory, "--source", Array.join(sources, ",")],
      directory,
    );
    const testFiles = Array.sort(
      Array.map(oracleFiles, (file) => join(options.pkg, file)),
      Order.String,
    );
    const found = declarationsIn(typescript, options.pkg, options.sources, testFiles);
    const request = ownersRequest(options.pkg, found.sources, [], found.declarations);
    return { kind: "read", judged: found.sources, request };
  } catch (error) {
    return { kind: "ended", answer: endedBy(error) };
  }
};

const mutantsIn = (pkg: string, sources: ReadonlyArray<string>): ReadonlyArray<Mutant> => {
  const mutants: Array<Mutant> = [];
  for (const source of sources) {
    const path = realpathSync(join(pkg, source));
    const text = readFileSync(path, "utf8");
    mutants.push(...instrument(typescript, path, text, source, mutants.length).mutants);
  }
  return mutants;
};

const answer = (program: Program, reading: Reading): OwnershipAnswer => {
  if (reading.kind === "ended") {
    return reading.answer;
  }
  const { judged, request } = reading;
  const { pkg, declarations } = request;
  try {
    const owners = ownership(typescript, program, pkg, declarations);
    const mutants = mutantsIn(pkg, judged);
    nameMutants(pkg, judged, declarations, mutants, owners);
    const unowned = Array.flatMap(mutants, ({ id, source, position, probeGuard }) => {
      const unit = owners.at(source, position);
      return probeGuard === true || unit.owners.size > 0
        ? []
        : [{ id, source, function: unit.name, outcome: "unowned" as const }];
    });
    return { kind: "found", unowned };
  } catch (error) {
    return endedBy(error);
  }
};

const questions = Result.getOrThrow(
  Schema.decodeResult(OwnershipQuestions)(readFileSync(STDIN, "utf8")),
);
const readings = Array.map(questions, read);
const program = ownersProgram(
  typescript,
  Array.flatMap(readings, (reading) => (reading.kind === "read" ? [reading.request] : [])),
);
const answers = Array.map(readings, (reading) => answer(program, reading));
process.stdout.write(Result.getOrThrow(Schema.encodeResult(OwnershipAnswers)(answers)));
