import { Array, String } from "effect";
import { globalReads } from "./crypto.ts";
import { effectMessage } from "./meta.ts";
import type { RuleDefinition } from "./rule.ts";
import {
  describeWorkspace,
  isPageScriptFile,
  isUiServerFile,
  moduleLoadListeners,
  SCOPE_OPTION_SCHEMA,
  scopedProductionFile,
} from "./scope.ts";

type Replacement = {
  readonly packages: ReadonlyArray<string>;
  readonly use: string;
};

const REPLACEMENTS: ReadonlyArray<Replacement> = [
  {
    packages: ["zod", "valibot", "yup", "arktype", "@sinclair/typebox"],
    use: '`Schema` from "effect"',
  },
  {
    packages: ["axios", "ky", "got", "node-fetch", "undici", "ofetch"],
    use: '`HttpClient` from "effect/http"',
  },
  {
    packages: ["pino", "winston", "consola", "bunyan"],
    use: '`Effect.log*` and `Logger` from "effect"',
  },
  {
    packages: ["dayjs", "date-fns", "moment", "luxon"],
    use: '`DateTime` and `Duration` from "effect"',
  },
  {
    packages: ["uuid", "nanoid", "ulid", "cuid", "@paralleldrive/cuid2"],
    use: '`SecureRandom` from "effect/crypto" (`uuidV4`, `uuidV7`, `ulid`, or `randomBytes`)',
  },
  {
    packages: ["p-retry", "async-retry"],
    use: '`Schedule` and `Effect.retry` from "effect"',
  },
  {
    packages: ["p-limit", "p-queue"],
    use: '`Semaphore` (`Semaphore.make`) and `Queue` from "effect"',
  },
  { packages: ["lru-cache"], use: '`Cache` from "effect"' },
  { packages: ["bcryptjs", "bcrypt"], use: '`Password` and `Kdf` from "effect/crypto"' },
  {
    packages: ["commander", "yargs", "cac"],
    use: '`Command`, `Flag`, and `Argument` from "effect/cli"',
  },
];

const REPLACEMENT_BY_PACKAGE: ReadonlyMap<string, string> = new Map(
  Array.flatMap(REPLACEMENTS, ({ packages, use }) =>
    Array.map(packages, (name): readonly [string, string] => [name, use]),
  ),
);

function packageOf(source: string): string {
  return Array.join(
    String.split(source, "/").slice(0, String.startsWith("@")(source) ? 2 : 1),
    "/",
  );
}

export const preferEffectStdlib: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow third-party packages that Effect 4 replaces (schemas, HTTP clients, loggers, dates, ids, retries, concurrency, caches, password hashing, CLI parsers) in production files outside tooling and the effect pack's hosts. Type-only imports pass, and so do *.page-script.{ts,mts,cts} files.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedProductionFile(context.options, context.filename);
    if (file === undefined || isPageScriptFile(context.filename)) {
      return {};
    }
    return moduleLoadListeners(({ node, source }) => {
      const use = REPLACEMENT_BY_PACKAGE.get(packageOf(source));
      if (use !== undefined) {
        context.report({
          node,
          message: effectMessage(
            `${describeWorkspace(file)} must not load "${source}"; use ${use}.`,
            "starship-effect/prefer-effect-stdlib",
          ),
        });
      }
    });
  },
};

export const noRawFetch: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow the global fetch in production files outside tooling and the effect pack's hosts; use HttpClient.HttpClient from effect/http. Browser files of a ui package may call fetch; its server files (ui.serverPaths) may not. A *.page-script.{ts,mts,cts} file may, since it runs in a remote browser page.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedProductionFile(context.options, context.filename);
    if (
      file === undefined ||
      isPageScriptFile(context.filename) ||
      (file.workspace.kind === "ui" && !isUiServerFile(file, context.filename))
    ) {
      return {};
    }
    return {
      Program(program) {
        for (const read of globalReads(program, "fetch")) {
          context.report({
            node: read.node,
            message: effectMessage(
              `${describeWorkspace(file)} must not use the global \`${read.text}\`.`,
              "starship-effect/no-raw-fetch",
            ),
          });
        }
      },
    };
  },
};
