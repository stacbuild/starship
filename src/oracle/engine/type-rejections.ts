import { Array, Function, String } from "effect";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { TypeProblem } from "./type-errors.ts";
import { findTypeErrors } from "./type-errors.ts";

type TypedPackage = {
  readonly root: string;
  readonly directory: string;
  readonly tsconfig: string | undefined;
};

type SchemaMistake = {
  readonly number?: number | undefined;
  readonly source?: string | undefined;
  readonly schema?: boolean | undefined;
  readonly position?: number | undefined;
  readonly original?: string | undefined;
  readonly replacement?: string | undefined;
};

export type JudgedMistake = SchemaMistake & {
  readonly id: string;
  readonly outcome: string;
  readonly detectedOutcome?: string | undefined;
};

type Change = { readonly file: string; readonly text: string };

export const TYPE_ERROR = "type-error";

const SETTLED: ReadonlySet<string> = new Set(["killed", "unowned", TYPE_ERROR]);
const COPIES_AT_ONCE = 32;
const NO_FIELD = "...{}";
const UNUSED_NAMES: ReadonlySet<number> = new Set([6133, 6192, 6196, 6198, 6199, 6205]);

export const isUnnoticedSchemaMistake = (mistake: JudgedMistake): boolean => {
  const { schema, outcome, detectedOutcome = "unowned" } = mistake;
  return schema === true && !SETTLED.has(outcome === "uncovered" ? detectedOutcome : outcome);
};

const linkCopy = (root: string, copy: string, { file, text }: Change): void => {
  let from = root;
  let to = copy;
  for (const part of String.split(relative(root, file), sep)) {
    mkdirSync(to);
    for (const name of readdirSync(from)) {
      if (name !== part && name !== ".git") {
        symlinkSync(join(from, name), join(to, name));
      }
    }
    from = join(from, part);
    to = join(to, part);
  }
  writeFileSync(to, text);
};

const problemsByCopy = (
  copies: string,
  errors: ReadonlyArray<TypeProblem>,
): ReadonlyMap<string, ReadonlySet<string>> => {
  const problems = new Map<string, Set<string>>();
  for (const { file, code, message } of errors) {
    const [copy = "", ...path] = String.split(relative(copies, file), sep);
    if (!UNUSED_NAMES.has(code)) {
      const known = problems.get(copy) ?? new Set();
      problems.set(copy, known.add(`${Array.join(path, "/")} ${code} ${message}`));
    }
  }
  return problems;
};

const changeOf = (directory: string, mistake: SchemaMistake): Change => {
  const { source = "", position = 0, original = "", replacement = "" } = mistake;
  const file = join(directory, source);
  const text = readFileSync(file, "utf8");
  const end = position + original.length;
  if (String.slice(position, end)(text) !== original) {
    throw new Error(`${source} changed during the check`);
  }
  const written = replacement === "" ? NO_FIELD : replacement;
  return { file, text: `${String.slice(0, position)(text)}${written}${String.slice(end)(text)}` };
};

const rejectedOf = async (
  root: string,
  config: string,
  changes: ReadonlyArray<Change>,
): Promise<ReadonlySet<number>> => {
  const copies = realpathSync(mkdtempSync(join(tmpdir(), "starship-oracle-copies-")));
  try {
    const [first] = changes;
    const unchanged =
      first === undefined ? [] : [{ file: first.file, text: readFileSync(first.file, "utf8") }];
    const all = [...unchanged, ...changes];
    for (const [index, change] of all.entries()) {
      linkCopy(root, join(copies, globalThis.String(index)), change);
    }
    const projects = Array.map(all, (_, index) => ({
      config: join(copies, globalThis.String(index), config),
      files: [],
    }));
    const [found] = await findTypeErrors([projects]);
    if (found?.kind === "failed") {
      throw new Error(found.error);
    }
    const problems = problemsByCopy(copies, found?.errors ?? []);
    const before = problems.get("0") ?? new Set();
    return new Set(
      Array.filter([...changes.keys()], (index) =>
        Array.some(
          [...(problems.get(globalThis.String(index + 1)) ?? [])],
          (problem) => !before.has(problem),
        ),
      ),
    );
  } finally {
    rmSync(copies, { recursive: true, force: true });
  }
};

export const findMistyped: {
  <Mistake extends SchemaMistake>(
    mistakes: ReadonlyArray<Mistake>,
  ): (typed: TypedPackage) => Promise<ReadonlySet<Mistake>>;
  <Mistake extends SchemaMistake>(
    typed: TypedPackage,
    mistakes: ReadonlyArray<Mistake>,
  ): Promise<ReadonlySet<Mistake>>;
} = Function.dual(
  2,
  async <Mistake extends SchemaMistake>(
    { root, directory, tsconfig = "tsconfig.json" }: TypedPackage,
    mistakes: ReadonlyArray<Mistake>,
  ): Promise<ReadonlySet<Mistake>> => {
    const top = realpathSync(root);
    const pkg = realpathSync(directory);
    const config = relative(top, resolve(pkg, tsconfig));
    const mistyped = new Set<Mistake>();
    if (String.startsWith("..")(config) || isAbsolute(config) || !existsSync(join(top, config))) {
      return mistyped;
    }
    for (let start = 0; start < mistakes.length; start += COPIES_AT_ONCE) {
      const chunk = mistakes.slice(start, start + COPIES_AT_ONCE);
      const changes = Array.map(chunk, (mistake) => changeOf(pkg, mistake));
      for (const index of await rejectedOf(top, config, changes)) {
        const mistake = chunk[index];
        if (mistake !== undefined) {
          mistyped.add(mistake);
        }
      }
    }
    return mistyped;
  },
);

export const withTypeErrors: {
  <Judged extends JudgedMistake>(
    results: ReadonlyArray<Judged>,
    wellTyped?: ReadonlySet<number | undefined>,
  ): (typed: TypedPackage) => Promise<ReadonlyArray<Judged>>;
  <Judged extends JudgedMistake>(
    typed: TypedPackage,
    results: ReadonlyArray<Judged>,
    wellTyped?: ReadonlySet<number | undefined>,
  ): Promise<ReadonlyArray<Judged>>;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null && !Array.isArray(args[0]),
  async <Judged extends JudgedMistake>(
    typed: TypedPackage,
    results: ReadonlyArray<Judged>,
    wellTyped: ReadonlySet<number | undefined> = new Set(),
  ): Promise<ReadonlyArray<Judged>> => {
    const unnoticed = Array.filter(results, isUnnoticedSchemaMistake);
    const mistyped = await findMistyped(
      typed,
      Array.filter(unnoticed, ({ number }) => !wellTyped.has(number)),
    );
    return Array.map(results, (result) =>
      mistyped.has(result) ? { ...result, outcome: TYPE_ERROR } : result,
    );
  },
);
