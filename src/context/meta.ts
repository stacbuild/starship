import type { RuleMeta } from "../core/index.ts";

const EM_DASH_ESCAPE = String.raw`"\u2014"`;

export const CONTEXT_RULE_META = {
  "starship/context": {
    id: "starship/context",
    why: "Agents read AGENTS.md, CONTEXT-MAP.md, and the glossaries before they read code. Each domain package and each vendor package that owns a db slice therefore keeps a GLOSSARY.md of its nouns and a row in CONTEXT-MAP.md, and the context files stay short, filled in, and free of broken links.",
    ways: [
      {
        safety: "safe",
        text: "Run `bunx starship init` to write the starter files that are missing, then replace their placeholders. Fix or remove each broken link.",
      },
      {
        safety: "care",
        text: "Write the package's GLOSSARY.md from the nouns its schemas and API types already use, and add a row with the package's directory or name to CONTEXT-MAP.md.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunsets.yaml entry while legacy packages get their docs one by one: add waiveLint: [{ rule: starship/context, path: contexts/legacy-orders }]. It waives only the missing GLOSSARY.md and the missing CONTEXT-MAP.md row of the packages its path matches, never the root files, broken links, or line caps, and it stops when the entry expires.",
      },
    ],
    example: {
      finding: "domain workspace `packages/orders` is missing from CONTEXT-MAP.md",
      fixed:
        "CONTEXT-MAP.md has a row for packages/orders, and packages/orders/GLOSSARY.md defines Refund",
    },
  },
  "starship/allowed-markdown": {
    id: "starship/allowed-markdown",
    why: "Markdown lives only where Starship checks it: the root context files, docs/, .github/, skills/, templates/, the agent skill directories, and the GLOSSARY.md of a domain or stateful vendor package, of a package that holds oracle files, or of a package that featuresFrom names. A README.md, CONTEXT.md, SPEC.md, or RULES.md anywhere else restates rules that the oracle laws already hold, and no check keeps the two in step.",
    ways: [
      {
        safety: "safe",
        text: "Delete the file when the code, its oracle laws, and the glossaries already say what it says.",
      },
      {
        safety: "care",
        text: "Route each fact to its home, then delete the file: domain nouns to GLOSSARY.md, behavioral rules to *.oracle.test.ts files (recorded in oracles.lock), and architecture to CONTEXT-MAP.md or docs/.",
      },
      {
        safety: "person",
        text: "Ask the owner to list the path in Starship.context({ allowMarkdown }) when a tool needs the file there, or for a sunset waiveLint entry while its content moves.",
      },
    ],
    example: {
      finding: "packages/orders/README.md is not one of the Markdown files Starship allows",
      fixed:
        "packages/orders/README.md is deleted; packages/orders/GLOSSARY.md defines Refund, and refund.oracle.test.ts states when one is allowed",
    },
  },
  "starship/glossary-redefinition": {
    id: "starship/glossary-redefinition",
    why: "The root GLOSSARY.md defines each shared term once. A package GLOSSARY.md that defines the same term again gives one word two meanings, and a reader of either file never learns about the other.",
    ways: [
      {
        safety: "safe",
        text: "Delete the package entry and use the term as the root GLOSSARY.md defines it. An entry that only points there, such as `See the root GLOSSARY.md`, passes.",
      },
      {
        safety: "care",
        text: "Rename the package entry, and its uses in the code, when the package means a different concept.",
      },
      {
        safety: "person",
        text: "Ask the owner to change the root definition when the package entry is the right one.",
      },
    ],
    example: {
      finding:
        'packages/orders/GLOSSARY.md redefines "Account", which the root GLOSSARY.md already defines',
      fixed:
        "packages/orders/GLOSSARY.md defines Billing Account, and Account keeps its root meaning",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type ContextRuleId = keyof typeof CONTEXT_RULE_META;

export const PROSE_RULE_META = {
  "starship/no-em-dash": {
    id: "starship/no-em-dash",
    why: "The em-dash is a prose tell; plain punctuation reads the same and stays greppable. The prose check reads every text file git lists, so code, styles, SQL, and scripts follow the same rule as docs.",
    ways: [
      { safety: "safe", text: "Use a period, colon, comma, parentheses, or an ASCII hyphen." },
      {
        safety: "care",
        text: `Write a data literal that must render the character as the escape \`${EM_DASH_ESCAPE}\` or the HTML entity \`&mdash;\`.`,
      },
      {
        safety: "person",
        text: "List a whole content tree such as `changes/**` in `Starship.prose({ exclude })` once its owner confirms the tree holds data rather than prose.",
      },
    ],
    example: { finding: '"alpha \u2014 beta"', fixed: '"alpha: beta"' },
  },
  "starship/chat-residue": {
    id: "starship/chat-residue",
    why: "Chatbot openers and sign-offs carry no technical fact and mark a committed doc as pasted from an assistant.",
    ways: [
      { safety: "safe", text: "Delete the conversational filler and keep only technical facts." },
    ],
    example: {
      finding: "Great question! The worker retries twice.",
      fixed: "The worker retries twice.",
    },
  },
  "starship/placeholder-residue": {
    id: "starship/placeholder-residue",
    why: "A placeholder ships an unfinished doc as if it were finished.",
    ways: [
      {
        safety: "safe",
        text: "Delete the placeholder when the section reads complete without it.",
      },
      { safety: "care", text: "Replace the placeholder with the content it stands in for." },
    ],
    example: {
      finding: "[TODO: describe retries]",
      fixed: "The worker retries a failed job twice.",
    },
  },
  "starship/negative-parallelism": {
    id: "starship/negative-parallelism",
    why: "A contrast with a claim nobody made spends a sentence on rhetoric; the direct statement carries the same fact.",
    ways: [
      {
        safety: "safe",
        text: "State the direct positive fact once instead of staging a contrast.",
      },
    ],
    example: {
      finding: "This design is not just fast for reads but reliable under load.",
      fixed: "Reads return in 5 ms, and the queue retries failed writes.",
    },
  },
  "starship/copula-inflation": {
    id: "starship/copula-inflation",
    why: "Phrases like `serves as` and `plays a key role` dress up a plain is or has and hide what the code does.",
    ways: [{ safety: "safe", text: "Use a plain verb such as `is`, `has`, `runs`, or `acts`." }],
    example: {
      finding: "The adapter serves as the sole client.",
      fixed: "The adapter is the only client.",
    },
  },
  "starship/trailing-analysis": {
    id: "starship/trailing-analysis",
    why: "A trailing clause like `, ensuring consistency` asserts a benefit without showing how the code earns it.",
    ways: [
      { safety: "safe", text: "Drop the commentary tail." },
      {
        safety: "care",
        text: "Split the claim into a concrete second sentence that names the mechanism.",
      },
    ],
    example: {
      finding: "The worker retries failed jobs, ensuring eventual consistency.",
      fixed: "The worker retries a failed job until it succeeds or lands in the dead-letter queue.",
    },
  },
  "starship/throat-clearing": {
    id: "starship/throat-clearing",
    why: "Transition openers such as `Moreover` delay the point and add no fact.",
    ways: [
      {
        safety: "safe",
        text: "Delete the transition phrase and lead with the concrete point.",
      },
    ],
    example: { finding: "Moreover, the cache expires hourly.", fixed: "The cache expires hourly." },
  },
  "starship/ai-hype-vocab": {
    id: "starship/ai-hype-vocab",
    why: "Hype words such as `seamless` and `cutting-edge` claim quality without naming a behavior a reader can check.",
    ways: [
      { safety: "safe", text: "Delete the hype word when the sentence still reads without it." },
      {
        safety: "care",
        text: "Replace it with plain concrete words naming what the code actually does.",
      },
    ],
    example: {
      finding: "A seamless Stripe integration.",
      fixed: "Checkout creates a Stripe session and stores its id on the order.",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };

export type ProseRuleId = keyof typeof PROSE_RULE_META;
