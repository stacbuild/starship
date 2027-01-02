import { basename } from "node:path";
import { Array, Option, Schema, String } from "effect";
import { isOracleFile } from "./files.ts";
import { constLookupOf, oraclePropertyCalls, resolveLawStatement } from "./law-calls.ts";
import { oracleMessage } from "./meta.ts";
import type { RuleDefinition } from "./rule.ts";
import { normalizeLawText } from "./static-text.ts";

const DEFAULT_MAX_SENTENCE_WORDS = 20;

const DEFAULT_ALLOWED_TERMS: ReadonlyArray<string> = [
  "base64url",
  "rUSD",
  "ed25519",
  "gRPC",
  "mTLS",
  "iPhone",
  "iCloud",
  "camelCase",
  "iOS",
  "macOS",
  "e2e",
  "httpOnly",
  "sameSite",
  "oAuth",
  "typeAware",
  "devDependencies",
  "packageJson",
];

const ACTIONS =
  "reported|marked|stored|ignored|recorded|reused|logged|skipped|cleared|sent|kept|dropped|returned|created|saved|refused|accepted|declined|approved|revoked|removed|ordered|settled|released|confirmed|counted|touched|encoded|decoded|mapped|combined|capped|extracted|normalized|loaded|fetched|checked|freed|deducted|charged|billed|dispatched|emitted|published|notified|retried|queued|cancell?ed|stopped|updated|changed|read|written|bound|listed|named|shown|used|asked|told|made|run|given|taken|seen|put|cut|hit";

const CAPABILITY = globalThis.String
  .raw`\b(?:can|could)(?:not|n't|'t)?(?:\s+(?:not|never|only|still|also|always|no\s+longer))?\s+`;

const PASSIVE = new RegExp(
  `\\b(?:(?:is|are|was|were)(?:n't|\\s+(?:not|never|no\\s+longer|being))?|(?:(?<!${CAPABILITY})be|been)(?:\\s+(?:not|never))?)\\s+(?:${ACTIONS})\\b`,
  "gi",
);

const PREAMBLE = /^for (?:every|each|all|any) /i;

const URL = /\bhttps?:\/\/\S+/g;

const FORMULA = /\s=\s|&&|\|\||<=|>=|===|!==|==|!=|=>/g;

const IDENTIFIER = /\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[a-zA-Z_][A-Za-z0-9_]*\(\)/g;

const SENTENCE_END = /(?<=[.!?]["')]*)\s+/;

const LINE_END = /[.!?:]["')]*$/;

const BULLET = /^[-*] /;

const EXCERPT_WORDS = 8;

type ReadabilityLimits = {
  readonly maxWords: number;
  readonly allowTerms: ReadonlySet<string>;
};

const ReadabilityOptions = Schema.Struct({
  maxWords: Schema.optionalKey(Schema.Int),
  allowTerms: Schema.String.pipe(Schema.Array, Schema.optionalKey),
});

const decodeOptions = Schema.decodeUnknownOption(ReadabilityOptions);

function unitsOf(text: string): ReadonlyArray<string> {
  const units: Array<string> = [];
  let current = "";
  const flush = (): void => {
    if (current.length > 0) {
      units.push(current);
      current = "";
    }
  };
  for (const line of String.split(text, "\n")) {
    if (line.length === 0) {
      flush();
      continue;
    }
    if (BULLET.test(line)) {
      flush();
      current = String.replace(BULLET, "")(line);
      continue;
    }
    if (current.length === 0 || LINE_END.test(current)) {
      flush();
      current = line;
    } else {
      current = `${current} ${line}`;
    }
  }
  flush();
  return units;
}

function sentencesOf(statement: string): ReadonlyArray<string> {
  return Array.filter(
    Array.flatMap(unitsOf(normalizeLawText(statement)), (unit) => String.split(unit, SENTENCE_END)),
    (sentence) => sentence.length > 0,
  );
}

function quotedMatches(sentence: string, pattern: RegExp): ReadonlyArray<string> {
  return [
    ...new Set(
      Array.map([...String.matchAll(pattern)(sentence)], ([match]) => `\`${String.trim(match)}\``),
    ),
  ];
}

function excerpt(sentence: string): string {
  const words = String.split(sentence, " ");
  return words.length <= EXCERPT_WORDS
    ? sentence
    : `${Array.join(words.slice(0, EXCERPT_WORDS), " ")} ...`;
}

function sentenceProblems(sentence: string, limits: ReadabilityLimits): ReadonlyArray<string> {
  const words = String.split(sentence, " ").length;
  const withoutUrls = String.replace(URL, "")(sentence);
  const passive = quotedMatches(sentence, PASSIVE);
  const formulas = quotedMatches(withoutUrls, FORMULA);
  const identifiers = Array.filter(
    quotedMatches(withoutUrls, IDENTIFIER),
    (quoted) => !limits.allowTerms.has(String.slice(1, -1)(quoted)),
  );
  return [
    ...(words > limits.maxWords
      ? [`has ${words} words, over the ${limits.maxWords}-word limit; split it`]
      : []),
    ...(String.includes(";")(sentence)
      ? ["joins clauses with a semicolon; write two sentences"]
      : []),
    ...(PREAMBLE.test(sentence) ? ["opens like a formal proof; start with who or what acts"] : []),
    ...(passive.length > 0
      ? [`uses the passive voice (${Array.join(passive, ", ")}); name who acts`]
      : []),
    ...(formulas.length > 0
      ? [`holds a code formula (${Array.join(formulas, ", ")}); say it in words`]
      : []),
    ...(identifiers.length > 0
      ? [`names internal identifiers (${Array.join(identifiers, ", ")}); use the domain term`]
      : []),
  ];
}

export const lawReadability: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep each oracleProperty law statically declared in the oracle file and its law.statement in plain rules: sentences and bullets of at most maxWords words (20 by default), active voice for actions (a state such as `is expired` and an ability such as `cannot be read` pass), and no semicolon, `For every` preamble, code formula, or internal camelCase identifier outside allowTerms.",
    },
    schema: [
      {
        type: "object",
        properties: {
          maxWords: { type: "integer", minimum: 1 },
          allowTerms: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    if (!isOracleFile(basename(context.filename))) {
      return {};
    }
    const option = Option.getOrUndefined(decodeOptions(context.options?.[0]));
    const limits: ReadabilityLimits = {
      maxWords: option?.maxWords ?? DEFAULT_MAX_SENTENCE_WORDS,
      allowTerms: new Set([...DEFAULT_ALLOWED_TERMS, ...(option?.allowTerms ?? [])]),
    };
    return {
      Program(program) {
        const lookup = constLookupOf(program);
        for (const call of oraclePropertyCalls(program)) {
          const resolved = resolveLawStatement(call, lookup);
          if (resolved.kind === "error") {
            context.report({
              node: resolved.node,
              message: oracleMessage(resolved.message, "oracle/law-readability"),
            });
            continue;
          }
          for (const sentence of sentencesOf(resolved.text)) {
            for (const problem of sentenceProblems(sentence, limits)) {
              context.report({
                node: resolved.node,
                message: oracleMessage(
                  `The law sentence "${excerpt(sentence)}" ${problem}.`,
                  "oracle/law-readability",
                ),
              });
            }
          }
        }
      },
    };
  },
};
