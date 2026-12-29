import { Array, String } from "effect";
import { basename } from "node:path";
import { isOracleFile } from "./files.ts";
import { isOraclePropertyCall, lawText } from "./law-text.ts";
import { oracleMessage } from "./meta.ts";
import type { RuleDefinition } from "./rule.ts";

const FAKE_ATTRIBUTION: ReadonlyArray<RegExp> = [
  /\bDecision by\b.+\(GitHub\s+[^)]+\)/i,
  /\(GitHub\s+[^)]+\)/i,
];

export const noFakeAttribution: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep person and GitHub approval stamps out of oracleProperty law.authority; authority points to where the rule is documented.",
    },
    schema: [],
  },
  create(context) {
    if (!isOracleFile(basename(context.filename))) {
      return {};
    }
    return {
      CallExpression(node) {
        if (!isOraclePropertyCall(node)) {
          return;
        }
        const authority = lawText(node, "authority");
        if (
          authority === undefined ||
          !Array.some(FAKE_ATTRIBUTION, (pattern) => pattern.test(authority.text))
        ) {
          return;
        }
        context.report({
          node: authority.node,
          message: oracleMessage(
            "This law.authority carries a person's approval stamp, such as `Decision by <name> (GitHub <login>)`. An agent cannot prove who approved a law, and oracles.lock records human review. Point authority at where the rule is written: GLOSSARY.md, an ADR, or an external spec.",
            "oracle/no-fake-attribution",
          ),
        });
      },
    };
  },
};

const UPSTREAM = /\bhttps?:\/\/\S+|\S*\bnode_modules[\\/]\S+/gi;

const README = /(?<![\w.-])README\.md(?![\w-]|\.\w)/i;

export const noReadmeAuthority: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep a repository README.md out of oracleProperty law.authority; authority points to a source the package did not write for itself. A URL and a file under node_modules pass.",
    },
    schema: [],
  },
  create(context) {
    if (!isOracleFile(basename(context.filename))) {
      return {};
    }
    return {
      CallExpression(node) {
        if (!isOraclePropertyCall(node)) {
          return;
        }
        const authority = lawText(node, "authority");
        if (authority === undefined || !README.test(String.replace(UPSTREAM, "")(authority.text))) {
          return;
        }
        context.report({
          node: authority.node,
          message: oracleMessage(
            "This law.authority points at a README.md. A README that a package writes about itself is not an independent authority: it repeats the law, so the two agree even when both are wrong. Cite a source that already exists: an upstream spec, an issue or ticket, an external standard or contract, or the GLOSSARY.md definition of the term (nouns and scope only). Do NOT create a new ADR or Markdown doc to restate behavioral rules that oracles.lock already owns. When no source exists, ask a person for the authoritative one.",
            "oracle/no-readme-authority",
          ),
        });
      },
    };
  },
};
