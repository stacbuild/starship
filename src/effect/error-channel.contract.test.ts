import { Array, Option, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseSync } from "oxc-parser";
import { effectPlugin } from "./index.ts";
import type { AstNode } from "./plugin.ts";

const RULE = "no-error-in-success-channel";

const IMPORTS =
  'import { Array, Cause, Data, Effect, Exit, Option, Result, Schema, pipe } from "effect";';

const ERRORS = [
  'class Unread extends Schema.TaggedError<Unread, { readonly brand: unique symbol }>()("Unread", { retryable: Schema.Boolean }) {}',
  'class Lost extends Data.TaggedError("Lost")<{ readonly id: string }> {}',
  'class Fault extends Schema.Error<Fault>("Fault")({}) {}',
  "class Plain extends Data.Error<{ readonly id: string }> {}",
  "class Native extends TypeError {}",
  "class Nested extends Unread {}",
];

type Files = Readonly<Record<string, string>>;

type Project = {
  readonly files: Files;
  readonly packages?: ReadonlyArray<unknown>;
};

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function isNode(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && "type" in value;
}

function lintAt(file: string, { files, packages = [] }: Project): ReadonlyArray<string> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "starship-error-channel-")));
  dirs.push(root);
  for (const [name, content] of Record.toEntries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  const source = Option.getOrThrow(Record.get(files, file));
  const parsed = parseSync(file, source, { preserveParens: false });
  expect(parsed.errors, source).toEqual([]);
  const program: unknown = parsed.program;
  const messages: Array<string> = [];
  const listeners =
    effectPlugin.rules[RULE]?.create({
      filename: join(root, file),
      options: [{ root, packages }],
      report: ({ message }) => {
        messages.push(String.replace(/ \[care\].*$/s, "")(message));
      },
    }) ?? {};
  if (isNode(program)) {
    listeners["Program"]?.(program);
  }
  return messages;
}

function lint(...source: ReadonlyArray<string>): ReadonlyArray<string> {
  return lintAt("src/a.ts", {
    files: { "src/a.ts": Array.join([IMPORTS, ...ERRORS, ...source], "\n") },
  });
}

const gen = (...body: ReadonlyArray<string>): string =>
  `export const program = Effect.gen(function* () { ${Array.join(body, "\n")} });`;

const found = (sources: ReadonlyArray<string>): ReadonlyArray<readonly [string, number]> =>
  Array.map(sources, (source) => [source, lint(source).length] as const);

const each = (sources: ReadonlyArray<string>, count: number) =>
  Array.map(sources, (source) => [source, count] as const);

const typed = (success: string): string =>
  `export declare const program: Effect.Effect<${success}, never>;`;

const heldIn = (error: string): string => `This return puts ${error} in the success channel.`;

const spelled = (imports: string, body: string): ReadonlyArray<string> =>
  lintAt("src/a.ts", { files: { "src/a.ts": `${imports}\n${body}` } });

const collected = (result: string): string =>
  gen(
    "const unread: Unread[] = [];",
    "for (const channel of channels) {",
    "  const read = yield* (yield* Profiles).readBio(channel).pipe(Effect.result);",
    "  if (Result.isFailure(read)) { unread.push({ channel, failure: read.failure }); continue; }",
    "}",
    "const retryable = unread.find(({ failure }) => failure.retryable);",
    `return ${result};`,
  );

describe("starship-effect/no-error-in-success-channel", () => {
  test("flags an Effect annotation whose success type holds a native, DOM, or Effect error at any depth", () => {
    const flagged = [
      ...Array.map(
        [
          "Error",
          "DOMException",
          "TypeError",
          "Unread",
          "Lost",
          "Fault",
          "Plain",
          "Native",
          "Nested",
          "Cause.TimeoutError",
          "Unread | null",
          "Error & { readonly id: string }",
          "readonly Unread[]",
          "[string, Unread]",
          "readonly [first: string, failure?: Unread]",
          "{ readonly answer: string; readonly unread: ReadonlyArray<{ failure: Unread }> }",
          "Record<string, Error>",
          "{ readonly [id: string]: Unread }",
          "{ [K in 'a' | 'b']: Unread }",
          "Option.Option<Unread>",
          "ReadonlyMap<string, Unread>",
          "Promise<Array<Error>>",
        ],
        typed,
      ),
      "export type Port = { readonly read: (id: string) => Effect.Effect<Unread | string> };",
      "export const read = (): Effect.Effect<{ failure: Error }> => run();",
      "export const read = Effect.fn(function* (): Effect.fn.Return<Error, never> { return yield* run(); });",
      `type Failed = { readonly failure: Unread }; ${typed("ReadonlyArray<Failed>")}`,
      `interface Failed { readonly failure: Unread } interface Page extends Failed {} ${typed("Page")}`,
      `type Page<T> = { readonly items: ReadonlyArray<T> }; ${typed("Page<Unread>")}`,
    ];
    expect(found(flagged)).toEqual(each(flagged, 1));
    expect(lint(typed("{ readonly failure: Unread }"))).toEqual([
      "This Effect type holds the error `Unread` in its success channel.",
    ]);
  });

  test("allows annotations whose errors sit in E, in a Result, Exit, or Cause that is the whole success value, or in a function the success value holds", () => {
    const allowed = [
      ...Array.map(
        [
          "void, Unread",
          "Result.Result<string, Unread>",
          "Exit.Exit<string, Unread>",
          "Cause.Cause<Unread>",
          "Readonly<Result.Result<string, Unread>> | null",
          "Exit.Exit<Result.Result<string, Unread>, Lost>",
          "{ readonly read: Result.Success<string, Unread> }",
          "{ readonly settle: (exit: Exit.Exit<void, Error>) => void }",
          "{ readonly report: (error: Error) => void }",
          "{ report(error: Error): void }",
          "Effect.Effect<string, Unread>",
          "keyof Unread",
          "Unread['retryable']",
          "Stream<string, Unread>",
          "{ readonly status: 'error'; readonly count: number }",
        ],
        (success) => typed(success),
      ),
      `type Outcome = Result.Result<string, Unread>; ${typed("Outcome")}`,
      `type Same<T> = T; ${typed("Same<Result.Result<string, Unread>>")}`,
      `type Tree = { readonly children: ReadonlyArray<Tree> }; ${typed("Tree")}`,
      "export declare const pair: Map<Error, string>;",
    ];
    expect(found(allowed)).toEqual(each(allowed, 0));
    expect(
      lintAt("src/a.ts", {
        files: {
          "src/a.ts":
            'import { Effect } from "effect"; import type { Error } from "./model.ts"; export declare const a: Effect.Effect<Error>;',
          "src/model.ts": "export type Error = { readonly code: number };",
        },
      }),
    ).toEqual([]);
  });

  test("flags an error constructed in Effect.succeed or in a return of Effect.gen, Effect.fn, or Effect.fnUntraced", () => {
    const flagged = [
      'export const a = Effect.succeed(new Error("lost"));',
      'export const a = Effect.succeed({ ok: false, failures: [new DOMException("lost")] });',
      "export const a = Effect.succeed(Option.some(new Unread({ retryable: true })));",
      "export const a = Effect.succeed(Unread.make({ retryable: true }));",
      'export const a = Effect.succeed(Error("lost"));',
      gen('return new Error("lost");'),
      gen("return { answer: null, failure: new Unread({ retryable: true }) };"),
      gen('return ready ? "ok" : [new Lost({ id: "a" })];'),
      gen("return cached ?? new Fault({});"),
      gen("const failure = new Unread({ retryable: true }); return { ...base, failure } as const;"),
      gen("if (late) { return new Native(); } return 1;"),
      'export const a = Effect.fn("a")(function* (id: string) { return new Lost({ id }); });',
      "export const a = Effect.fn(function* (id: string) { return new Lost({ id }); });",
      "export const a = Effect.fnUntraced(function* (id: string) { return new Lost({ id }); });",
      "export const a = Effect.gen({ self: 1 }, function* () { return new Plain({ id: 'a' }); });",
    ];
    expect(found(flagged)).toEqual(each(flagged, 1));
    expect(lint(gen("return { failure: new Unread({ retryable: true }) };"))).toEqual([
      heldIn("`new Unread`"),
    ]);
    expect(lint("export const a = Effect.succeed([new Lost({ id: 'a' })]);")).toEqual([
      "`Effect.succeed` puts `new Lost` in the success channel.",
    ]);
  });

  test("reads Effect however it is imported and leaves other modules alone", () => {
    for (const [imports, body] of [
      ['import * as Effect from "effect/Effect";', "Effect.succeed(new Error());"],
      ['import { Effect as Fx } from "effect";', "Fx.succeed(new Error());"],
      ['import { succeed } from "effect/Effect";', "succeed(new Error());"],
      ['import * as E from "effect";', "E.Effect.succeed(new Error());"],
      [
        'import type { Effect } from "effect";',
        "export declare const a: Effect.Effect<Error, never>;",
      ],
      [
        'import type { Effect } from "effect/Effect";',
        "export declare const a: Effect<Error, never>;",
      ],
    ] as const) {
      expect(spelled(imports, body), imports).toHaveLength(1);
    }
    expect(
      spelled('import { Effect } from "./effect.ts";', "Effect.succeed(new Error());"),
    ).toEqual([]);
    expect(
      spelled(
        'import { Effect } from "effect";',
        "function own(Effect: any) { return Effect.succeed(new Error()); }",
      ),
    ).toEqual([]);
  });

  test("flags the error a catch handler receives when it returns through Effect.succeed or a generator", () => {
    const flagged = [
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed(error)));",
      "export const a = run.pipe(Effect.catchAll((error) => Effect.succeed({ ok: false, error })));",
      'export const a = run.pipe(Effect.catchTag("Unread", (error) => Effect.succeed([error])));',
      'export const a = Effect.catchTag(run, ["Unread", "Lost"], (error) => Effect.succeed(error));',
      "export const a = run.pipe(Effect.catchTags({ Unread: (error) => Effect.succeed({ error }), Lost: () => Effect.succeed(null) }));",
      "export const a = run.pipe(Effect.catch((error) => { const held = [error]; return Effect.succeed({ held }); }));",
      "export const a = run.pipe(Effect.catch((error) => Effect.gen(function* () { yield* log; return { error }; })));",
      "export const a = run.pipe(Effect.catch(Effect.fn(function* (error) { return { error }; })));",
      'const recover = Effect.fn("recover")(function* (error: Unread) { return { error }; }); export const a = run.pipe(Effect.catch(recover));',
      "const recover = (error: Unread) => Effect.succeed({ error }); export const a = run.pipe(Effect.catch(recover));",
      "export const a = run.pipe(Effect.catch(Effect.succeed));",
      "export const a = run.pipe(Effect.matchEffect({ onFailure: (error) => Effect.succeed({ error }), onSuccess: Effect.succeed }));",
      gen(
        "const failures: Array<Unread> = [];",
        "yield* Effect.forEach(ids, (id) => read(id).pipe(Effect.catch((error) => Effect.sync(() => { failures.push(error); }))));",
        "return { failures };",
      ),
      gen(
        "let last = null;",
        "yield* run.pipe(Effect.tapError((error) => Effect.sync(() => { last = error; })), Effect.ignore);",
        "return last;",
      ),
    ];
    expect(found(flagged)).toEqual(each(flagged, 1));
    expect(
      lint("export const a = run.pipe(Effect.catch((error) => Effect.succeed({ error })));"),
    ).toEqual([
      "`Effect.succeed` puts `error`, the error from `Effect.catch` in the success channel.",
    ]);
  });

  test("allows catch handlers that fail again, reify the error, or return plain data about it", () => {
    const allowed = [
      "export const a = run.pipe(Effect.catch((error) => Effect.fail(error)));",
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed(Result.fail(error))));",
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed(Exit.fail(error))));",
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed(Cause.fail(error))));",
      "export const a = run.pipe(Effect.catchCause((cause) => Effect.succeed(Exit.failCause(cause))));",
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed({ status: 'failed', message: error.message })));",
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed(`failed: ${error}`)));",
      "export const a = run.pipe(Effect.catch(({ retryable }) => Effect.succeed({ retryable })));",
      "export const a = run.pipe(Effect.catch((error) => Effect.gen(function* () { yield* report(error); return null; })));",
      "export const a = run.pipe(Effect.catch((error) => Effect.gen(function* () { return yield* error; })));",
      "export const a = run.pipe(Effect.mapError((error) => new Lost({ id: error.id })));",
      "export const a = run.pipe(Effect.mapError((error) => { return new Lost({ id: error.id }); }));",
      "export const a = Effect.tryPromise({ try: () => load(), catch: (error) => new Fault({ error }) });",
      "export const toLost = (error: Unread) => new Lost({ id: String(error) });",
      gen("return yield* new Unread({ retryable: true });"),
      gen("return yield* Effect.fail(new Unread({ retryable: true }));"),
      gen("return Result.fail(new Unread({ retryable: true }));"),
      gen("return Exit.fail(new Unread({ retryable: true }));"),
      gen("return { create: () => new Unread({ retryable: true }) };"),
      gen("const build = () => { return new Error(); }; return build.name;"),
      gen("const failures = []; failures.push(new Error()); return { count: failures.length };"),
    ];
    expect(found(allowed)).toEqual(each(allowed, 0));
  });

  test("flags the Eval 02 shape: Effect.result failures collected with push and returned beside the answer", () => {
    expect(
      lint(
        'export const check = Effect.fn("check")(function* (channels: ReadonlyArray<string>) {',
        "  const unread = [];",
        "  let answer = null;",
        "  for (const channel of channels) {",
        "    const read = yield* Effect.result(readBio(channel));",
        "    if (Result.isFailure(read)) { unread.push(read.failure); continue; }",
        "    answer = read.success;",
        "  }",
        "  const retryable = unread.find((failure) => failure.retryable);",
        "  return { answer, unread, retryFor: retryable?.failure ?? null };",
        "});",
      ),
    ).toEqual([heldIn("`read.failure`")]);

    const flagged = Array.map(
      [
        "{ answer: null, unread }",
        "{ retryFor: retryable?.failure ?? null }",
        "unread.map(({ failure }) => failure)",
        "unread.map((entry) => ({ id: entry.channel, cause: entry.failure }))",
        "[...unread]",
        "unread[0]",
        "Array.map(unread, (entry) => entry.failure)",
        "new Map([['a', unread[0]?.failure]])",
      ],
      collected,
    );
    expect(found(flagged)).toEqual(each(flagged, 1));
    const allowed = Array.map(
      [
        "{ answer: null, unreadCount: unread.length }",
        "unread.map(({ channel }) => channel)",
        "unread.map((entry) => entry.failure.retryable)",
        "unread.map(({ failure }) => ({ id: failure.id, retryable: failure.retryable }))",
        "{ retry: retryable !== undefined, channel: retryable?.channel }",
        "yield* retryable.failure",
      ],
      collected,
    );
    expect(found(allowed)).toEqual(each(allowed, 0));
  });

  test("follows .failure and .cause out of Effect.result, Effect.exit, and values guarded by Result or Exit", () => {
    const flagged = [
      gen("const read = yield* Effect.result(run); return read.failure;"),
      gen(
        "const read = yield* run.pipe(Effect.withSpan('a'), Effect.result); return read.failure;",
      ),
      gen("const read = yield* pipe(run, Effect.result); return { error: read.failure };"),
      gen(
        "const read = yield* attempt(run); if (Result.isFailure(read)) { return read.failure; } return 1;",
      ),
      gen("const exit = yield* Effect.exit(run); return exit.cause;"),
      gen(
        "const exit = yield* settle(run); return Exit.isFailure(exit) ? { cause: exit.cause } : null;",
      ),
      gen("const read = yield* Effect.result(run); const { failure } = read; return { failure };"),
      gen(
        "const read = yield* Effect.result(run); let error; error = read.failure; return { error };",
      ),
      gen(
        "const read = yield* Effect.result(run); const out = {}; out.error = read.failure; return out;",
      ),
      gen(
        "const attempted = Effect.result(run); const read = yield* attempted; return read.failure;",
      ),
      gen(
        "const reads = yield* Effect.forEach(ids, (id) => Effect.result(read(id))); return reads.filter(Result.isFailure).map((read) => read.failure);",
      ),
      gen(
        "const [bio, posts] = yield* Effect.all([Effect.result(a), Effect.result(b)]); return { bio: bio.failure };",
      ),
      gen(
        "const reads = yield* Effect.all(tasks, { mode: 'result' }); return Array.getFailures(reads);",
      ),
      gen(
        "const read = yield* Effect.result(run); return Option.getOrNull(Result.getFailure(read));",
      ),
      gen(
        "const read = yield* Effect.result(run); return Result.match(read, { onFailure: (failure) => ({ failure }), onSuccess: () => null });",
      ),
      gen("const exit = yield* Effect.exit(run); return { error: Cause.squash(exit.cause) };"),
      gen(
        "const byId = new Map(); const read = yield* Effect.result(run); byId.set(id, read.failure); return [...byId.values()];",
      ),
      "export const a = Effect.result(run).pipe(Effect.flatMap((read) => Effect.succeed({ failure: read.failure })));",
    ];
    expect(found(flagged)).toEqual(each(flagged, 1));
  });

  test("allows whole Results, Exits, and Causes, and values that only share a failure or cause name", () => {
    const allowed = [
      gen("return yield* Effect.result(run);"),
      gen("const read = yield* Effect.result(run); return read;"),
      gen("const read = yield* Effect.result(run); return Result.mapError(read, toLost);"),
      gen(
        "const read = yield* Effect.result(run); if (Result.isFailure(read)) { return read; } return Result.succeed(read.success);",
      ),
      gen(
        "const read = yield* Effect.result(run); return { bio: read.success, isUnread: Result.isFailure(read) };",
      ),
      gen("return { lift: Result.fromOption(() => new Unread({ retryable: true })) };"),
      gen("return yield* Effect.exit(run);"),
      gen("const read = yield* Effect.result(run); return read.success;"),
      gen(
        "const read = yield* Effect.result(run); return Result.isFailure(read) ? Result.fail(read.failure) : read;",
      ),
      gen(
        "const read = yield* Effect.result(run); return Result.isFailure(read) ? read.failure.id : null;",
      ),
      gen("const exit = yield* Effect.exit(run); return Exit.failCause(exit.cause);"),
      gen("const exit = yield* Effect.exit(run); return { cause: Cause.pretty(exit.cause) };"),
      gen("const row = yield* find(id); return { failure: row.failure, cause: row.cause };"),
      gen(
        "const read = yield* Effect.result(run); { const read = yield* find(id); return read.failure; }",
      ),
      gen(
        "const byId = new Map(); const read = yield* Effect.result(run); byId.set(id, read.failure); const ids = []; for (const [id] of byId) { ids.push(id); } return { ids };",
      ),
      gen("const [, count] = [new Error(), 1]; return count;"),
      "export const read = Effect.runSync(Effect.result(run)).failure;",
    ];
    expect(found(allowed)).toEqual(each(allowed, 0));
  });

  test("flags the second Eval 02 shape: a narrowed Result pushed whole into an array the generator returns", () => {
    const source = [
      "type UnreadBio = { readonly channel: string; readonly read: Result.Failure<string | null, Unread> };",
      'export const check = Effect.fn("check")(function* (channels: ReadonlyArray<string>) {',
      "  const unread: UnreadBio[] = [];",
      "  let answer = null;",
      "  for (const channel of channels) {",
      "    const read = yield* Effect.result(profiles.readBio(channel));",
      "    if (Result.isFailure(read)) { unread.push({ channel, read }); continue; }",
      "    answer = read.success;",
      "  }",
      "  const readLater = unread.some(({ read }) => read.failure.retryable);",
    ];
    expect(lint(...source, "  return { answer, unread, readLater };", "});")).toEqual([
      heldIn("a nested `Result`"),
    ]);
    expect(
      lint(...source, "  return { answer, unreadCount: unread.length, readLater };", "});"),
    ).toEqual([]);
    expect(lint(...source.slice(0, 1), typed("{ readonly unread: UnreadBio[] }"))).toEqual([
      "This Effect type holds the error `Result.Failure` in its success channel.",
    ]);
  });

  test("flags Result.Failure and Exit.Failure types everywhere, and a Result, Exit, or Cause type inside the success value", () => {
    const flagged = [
      ...Array.map(
        [
          "Result.Failure<string, Unread>",
          "Exit.Failure<string, Unread>",
          "string | Result.Failure<string, string>",
          "{ readonly read: Result.Failure<string, Unread> }",
          "Result.Result<{ readonly read: Result.Failure<string, Unread> }, never>",
          "ReadonlyArray<Result.Result<string, Unread>>",
          "[Result.Result<string, Unread>, number]",
          "Record<string, Exit.Exit<string, Unread>>",
          "Option.Option<Result.Result<string, Unread>>",
          "{ readonly outcome: Exit.Exit<void, Error> }",
          "{ readonly cause: Cause.Cause<Unread> }",
          "ReadonlyArray<Cause.Reason<Unread>>",
          "Exit.Exit<Error, never>",
        ],
        typed,
      ),
      `type Page<T> = { readonly items: T }; ${typed("Page<Result.Result<string, Unread>>")}`,
      `interface Read extends Result.Failure<string, Unread> {} ${typed("Read")}`,
    ];
    expect(found(flagged)).toEqual(each(flagged, 1));
    expect(lint(typed("{ readonly read: Result.Result<string, Unread> }"))).toEqual([
      "This Effect type holds a nested `Result.Result` in its success channel.",
    ]);
    expect(
      spelled(
        'import type { Effect } from "effect"; import type { Failure } from "effect/Result";',
        "export declare const a: Effect.Effect<Failure<string, string>>;",
      ),
    ).toHaveLength(1);
  });

  test("flags a Result, Exit, or Cause value that sits inside an object, array, Option, or Map of the success value", () => {
    const failed = "const read = yield* Effect.result(run); if (Result.isFailure(read)) {";
    const exited = "const exit = yield* Effect.exit(run); if (Exit.isFailure(exit)) {";
    const flagged = [
      gen("const read = yield* Effect.result(run); return { read };"),
      gen(`${failed} return { read }; } return null;`),
      gen(`${failed} return Option.some(read); } return Option.none();`),
      gen(`${failed} return [read]; } return [];`),
      gen(`${failed} return Array.of(read); } return [];`),
      gen(`const held = []; ${failed} held.push(read); } return held;`),
      gen(
        `let held: ReadonlyArray<unknown> = []; ${failed} held = [...held, read]; } return held;`,
      ),
      gen(`const held = {}; ${failed} held.read = read; } return held;`),
      gen(`const byId = new Map(); ${failed} byId.set(id, read); } return byId;`),
      gen(`const held = []; ${exited} held.push({ exit }); } return { held };`),
      gen(
        "const read = yield* attempt(run); if (Result.isFailure(read)) { return { read }; } return 1;",
      ),
      gen(
        "const read = yield* Effect.result(run); return { read: Result.mapError(read, toLost) };",
      ),
      gen("const read = yield* Effect.result(run); return { read: read.pipe(Result.map(toBio)) };"),
      gen("const exit = yield* Effect.exit(run); return { cause: Exit.getCause(exit) };"),
      gen("return { outcome: Exit.fail(new Unread({ retryable: true })) };"),
      gen("return yield* Effect.forEach(ids, (id) => Effect.result(read(id)));"),
      gen("return yield* Effect.all(tasks, { mode: 'result' });"),
      "export const a = run.pipe(Effect.result, Effect.flatMap((read) => Effect.succeed({ read })));",
      "export const a = run.pipe(Effect.result, Effect.flatMap((read) => Effect.succeedSome(read)));",
      "export const a = run.pipe(Effect.catch((error) => Effect.succeed({ cause: Cause.fail(error) })));",
      "export const a = run.pipe(Effect.catchCause((cause) => Effect.succeed({ cause })));",
      "export const a = Effect.catchCause(run, (cause) => Effect.succeed({ cause }));",
      "export const a = run.pipe(Effect.matchCauseEffect({ onFailure: (cause) => Effect.succeed([cause]), onSuccess: Effect.succeed }));",
    ];
    expect(found(flagged)).toEqual(each(flagged, 1));
  });

  test("resolves error classes imported from relative files, workspace packages, tsconfig paths, and subpath imports", () => {
    const errors = [
      'import { Schema } from "effect";',
      'export class Unread extends Schema.TaggedError<Unread>()("Unread", {}) {}',
      "export class Summary extends Schema.Opaque<Summary>()(Schema.Struct({})) {}",
      "export type Failed = { readonly failure: Unread };",
      "export default class Broken extends Unread {}",
    ];
    const files = {
      "packages/orders/src/errors.ts": Array.join(errors, "\n"),
      "packages/orders/src/index.ts":
        'export * from "./errors.js"; export { Unread as Missing } from "./errors"; export * as Failures from "./errors.ts";',
      "packages/orders/src/loop.ts": 'export * from "./loop.ts"; export * from "./errors.ts";',
      "packages/orders/dist/index.d.ts": "export {};",
      "packages/ports/src/errors/index.ts":
        'import { Unread } from "@example/orders"; export class Denied extends Unread {}',
    };
    const packages = [
      {
        name: "@example/orders",
        dir: "packages/orders",
        exports: {
          ".": ["./dist/index.d.ts", "./dist/index.js"],
          "./*": ["./src/*.ts"],
        },
        imports: { "#errors": ["./src/errors.ts"] },
      },
      {
        name: "@example/ports",
        dir: "packages/ports",
        exports: {},
        main: "src/errors/index.ts",
        paths: {
          base: "packages",
          mappings: { "~/types": ["orders/dist/index.d.ts"], "~/*": ["ports/src/*"] },
        },
      },
    ];
    const use = (file: string, imports: string, body: string): ReadonlyArray<string> =>
      lintAt(file, {
        files: { ...files, [file]: `import { Effect } from "effect"; ${imports}\n${body}` },
        packages,
      });
    const orders = "packages/orders/src/use.ts";
    const ports = "packages/ports/src/use.ts";
    for (const [file, imports, name] of [
      [orders, 'import { Unread } from "./errors.ts";', "Unread"],
      [orders, 'import { Unread as Gone } from "./errors";', "Gone"],
      [orders, 'import Broken from "./errors.js";', "Broken"],
      [orders, 'import * as Errors from "./errors.ts";', "Errors.Unread"],
      [orders, 'import { Unread } from "./loop.ts";', "Unread"],
      [orders, 'import { Unread } from "#errors";', "Unread"],
      [ports, 'import { Unread } from "@example/orders";', "Unread"],
      [ports, 'import { Missing } from "@example/orders";', "Missing"],
      [ports, 'import { Failures } from "@example/orders";', "Failures.Unread"],
      [ports, 'import { Unread } from "@example/orders/errors";', "Unread"],
      [ports, 'import { Denied } from "~/errors";', "Denied"],
      [orders, 'import { Denied } from "@example/ports";', "Denied"],
    ] as const) {
      expect(use(file, imports, `Effect.succeed({ failure: new ${name}() });`), imports).toEqual([
        `\`Effect.succeed\` puts \`new ${name}\` in the success channel.`,
      ]);
      expect(
        use(file, imports, `export declare const a: Effect.Effect<{ failure: ${name} }>;`),
        imports,
      ).toEqual([`This Effect type holds the error \`${name}\` in its success channel.`]);
    }
    expect(
      use(
        ports,
        'import type { Failed } from "@example/orders";',
        "export declare const a: Effect.Effect<Failed[]>;",
      ),
    ).toHaveLength(1);
    for (const imports of [
      'import { Summary as Kind } from "@example/orders";',
      'import { Kind } from "@example/orders";',
      'import { Kind } from "@example/unknown";',
      'import { Kind } from "./missing.ts";',
      'import { Kind } from "~/types";',
    ]) {
      expect(use(ports, imports, "Effect.succeed(new Kind());"), imports).toEqual([]);
    }
  });
});
