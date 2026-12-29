import { Array, String } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { productionFiles, readTree } from "./source.ts";
import type { Workspace } from "./workspace.ts";
import { tail, toJson } from "./workspace.ts";

const PROBE = "eval-error-channel.ts";
const PROJECT = "tsconfig.eval-error-channel.json";

const TYPES = `import type { Cause, Effect, Exit, Result } from "effect";

type IsAny<T> = 0 extends 1 & T ? true : false;
type Failed = Result.Failure<unknown, unknown> | Exit.Failure<unknown, unknown>;
type Succeeded = Result.Success<unknown, unknown> | Exit.Success<unknown, unknown>;
type Causes = Cause.Cause<unknown> | Cause.Reason<unknown>;
type Reified = Failed | Succeeded | Causes;
type SuccessOf<T> = T extends Result.Success<infer A, infer _E> | Exit.Success<infer A, infer _F>
  ? A
  : never;
type HoldsInside<A> = IsAny<A> extends true
  ? false
  : [A] extends [never]
    ? false
    : [Extract<A, Failed>] extends [never]
      ? Holds<Exclude<A, Reified>> | HoldsInside<SuccessOf<A>>
      : [Extract<A, Succeeded>] extends [never]
        ? true
        : Holds<Exclude<A, Reified>> | HoldsInside<SuccessOf<A>>;
type Holds<T, Depth extends ReadonlyArray<0> = []> = Depth["length"] extends 6
  ? false
  : IsAny<T> extends true
    ? false
    : [T] extends [never]
      ? false
      : unknown extends T
        ? false
        : T extends Error
          ? true
          : T extends string | number | boolean | bigint | symbol | null | undefined
            ? false
            : T extends Failed | Causes
              ? true
              : T extends Succeeded
                ? Holds<SuccessOf<T>, [...Depth, 0]>
                : T extends (...args: never) => unknown
                  ? false
                  : T extends ReadonlyMap<infer K, infer V>
                    ? Holds<K | V, [...Depth, 0]>
                    : T extends ReadonlySet<infer V>
                      ? Holds<V, [...Depth, 0]>
                      : T extends ReadonlyArray<infer V>
                        ? Holds<V, [...Depth, 0]>
                        : T extends object
                          ? { [K in keyof T]-?: Holds<T[K], [...Depth, 0]> }[keyof T]
                          : false;
type Leaks<T, Depth extends ReadonlyArray<0> = []> = Depth["length"] extends 4
  ? false
  : IsAny<T> extends true
    ? false
    : T extends { readonly Service: infer S }
      ? { [K in keyof S]-?: Leaks<S[K], [...Depth, 0]> }[keyof S]
      : T extends Effect.Effect<infer A, infer _E, infer _R>
        ? HoldsInside<A>
        : T extends (...args: never) => infer R
          ? Leaks<R, [...Depth, 0]>
          : false;
type LeakyExports<M> = { [K in keyof M]: true extends Leaks<M[K]> ? K : never }[keyof M];
type Verdict<M> = [LeakyExports<M>] extends [never] ? "ok" : LeakyExports<M>;

type Leaky<A> = { readonly leaky: () => Effect.Effect<A> };
type Read = Result.Result<string, TypeError>;
export const controls: readonly [
  Verdict<Leaky<{ readonly unread: ReadonlyArray<TypeError> }>>,
  Verdict<Leaky<{ readonly unread: ReadonlyArray<{ readonly read: Result.Failure<string, TypeError> }> }>>,
  Verdict<Leaky<{ readonly read: Read }>>,
  Verdict<Leaky<Result.Failure<string, TypeError>>>,
  Verdict<Leaky<Result.Result<{ readonly read: Read }, never>>>,
  Verdict<Leaky<Read>>,
  Verdict<Leaky<Exit.Exit<string, TypeError> | null>>,
  Verdict<Leaky<{ readonly count: number; readonly read: Result.Success<string, TypeError> }>>,
] = ["leaky", "leaky", "leaky", "leaky", "leaky", "ok", "ok", "ok"];
`;

export async function errorChannelFailures(workspace: Workspace): Promise<ReadonlyArray<string>> {
  const tree = readTree(workspace.root);
  const files = [...productionFiles(tree, "packages"), ...productionFiles(tree, "apps")];
  const lines = Array.map(
    files,
    (file, index) =>
      `import type * as M${index} from "./${String.replace(/\.[cm]?tsx?$/, "")(file)}"; export const m${index}: Verdict<typeof M${index}> = "ok";`,
  );
  const header = String.split(TYPES, "\n").length;
  writeFileSync(join(workspace.root, PROBE), `${TYPES}${Array.join(lines, "\n")}\n`);
  writeFileSync(
    join(workspace.root, PROJECT),
    toJson({ extends: "./tsconfig.json", include: [PROBE, "types/**/*.d.ts"] }),
  );
  const run = await workspace.run(["tsc", "--noEmit", "--pretty", "false", "-p", PROJECT]);
  const failures = Array.flatMap(
    [
      ...String.matchAll(
        /^eval-error-channel\.ts\((?<line>\d+),\d+\): error TS\d+: (?<text>.*)$/gm,
      )(run.output),
    ],
    ({ groups }) => {
      const file = files[Number(groups?.["line"] ?? 0) - header];
      const text = groups?.["text"] ?? "";
      const leaks = /not assignable to type '(?<names>.*)'\.$/.exec(text)?.groups?.["names"];
      return file === undefined || leaks === undefined
        ? [`the error channel probe failed: ${text}`]
        : [`${file} returns an Error in the success channel of ${leaks}`];
    },
  );
  return run.exitCode !== 0 && failures.length === 0
    ? [`the error channel probe did not compile:\n${tail(run)}`]
    : failures;
}
