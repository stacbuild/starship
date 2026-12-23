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

export type TypedPackage = {
  readonly root: string;
  readonly directory: string;
  readonly tsconfig: string | undefined;
};

export type JudgedMistake = {
  readonly id: string;
  readonly outcome: string;
  readonly detectedOutcome?: string | undefined;
  readonly source?: string | undefined;
  readonly schema?: boolean | undefined;
  readonly position?: number | undefined;
  readonly original?: string | undefined;
  readonly replacement?: string | undefined;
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
  for (const part of relative(root, file).split(sep)) {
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
    const [copy = "", ...path] = relative(copies, file).split(sep);
    if (!UNUSED_NAMES.has(code)) {
      const known = problems.get(copy) ?? new Set();
      problems.set(copy, known.add(`${path.join("/")} ${code} ${message}`));
    }
  }
  return problems;
};

const changeOf = (directory: string, mistake: JudgedMistake): Change => {
  const { source = "", position = 0, original = "", replacement = "" } = mistake;
  const file = join(directory, source);
  const text = readFileSync(file, "utf8");
  const end = position + original.length;
  if (text.slice(position, end) !== original) {
    throw new Error(`${source} changed during the check`);
  }
  const written = replacement === "" ? NO_FIELD : replacement;
  return { file, text: `${text.slice(0, position)}${written}${text.slice(end)}` };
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
      linkCopy(root, join(copies, String(index)), change);
    }
    const projects = all.map((_, index) => ({
      config: join(copies, String(index), config),
      files: [],
    }));
    const [found] = await findTypeErrors([projects]);
    if (found?.kind === "failed") {
      throw new Error(found.error);
    }
    const problems = problemsByCopy(copies, found?.errors ?? []);
    const before = problems.get("0") ?? new Set();
    return new Set(
      [...changes.keys()].filter((index) =>
        [...(problems.get(String(index + 1)) ?? [])].some((problem) => !before.has(problem)),
      ),
    );
  } finally {
    rmSync(copies, { recursive: true, force: true });
  }
};

export const withTypeErrors = async <Judged extends JudgedMistake>(
  { root, directory, tsconfig = "tsconfig.json" }: TypedPackage,
  results: ReadonlyArray<Judged>,
): Promise<ReadonlyArray<Judged>> => {
  const top = realpathSync(root);
  const pkg = realpathSync(directory);
  const config = relative(top, resolve(pkg, tsconfig));
  const unnoticed = results.filter(isUnnoticedSchemaMistake);
  if (config.startsWith("..") || isAbsolute(config) || !existsSync(join(top, config))) {
    return results;
  }
  const rejected = new Set<Judged>();
  for (let start = 0; start < unnoticed.length; start += COPIES_AT_ONCE) {
    const chunk = unnoticed.slice(start, start + COPIES_AT_ONCE);
    const changes = chunk.map((mistake) => changeOf(pkg, mistake));
    for (const index of await rejectedOf(top, config, changes)) {
      const mistake = chunk[index];
      if (mistake !== undefined) {
        rejected.add(mistake);
      }
    }
  }
  return results.map((result) =>
    rejected.has(result) ? { ...result, outcome: TYPE_ERROR } : result,
  );
};
