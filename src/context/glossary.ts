import { Array, Function, Option, pipe, String } from "effect";
import { stripFencedCodeBlocks } from "./fences.ts";

type GlossaryTerm = {
  readonly key: string;
  readonly name: string;
  readonly definition: string;
};

type Heading = { readonly level: number; readonly name: string };

type Section = { readonly heading: Heading | undefined; readonly lines: ReadonlyArray<string> };

type OpenSection = { readonly heading: Heading | undefined; readonly lines: Array<string> };

type BoldEntry = { readonly name: string; readonly rest: string };

const HEADING = /^#{1,6}\s+/;
const BOLD_ENTRY = /^ ?([-*+]\s+)?(\*\*|__)(.+?)\2\s*(?:\([^)]*\)\s*)?(.*)$/;
const DEFINES = /^(?::|[-\u2013\u2014=]\s)\s*/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const CELL_BORDER = /(?<!\\)\|/;
const BOLD_CELL = /^(?:\*\*.+\*\*|__.+__)$/;

const TERM_COLUMNS = new Set(["term", "name", "concept", "entity", "noun", "word"]);
const DEFINITION_COLUMNS = new Set(["definition", "meaning"]);

const SECTION_HEADINGS = new Set([
  "scope",
  "out of scope",
  "purpose",
  "overview",
  "glossary",
  "vocabulary",
  "terms",
  "domain terms",
  "definitions",
  "concepts",
  "entities",
  "core entities",
  "references",
  "see also",
  "notes",
  "examples",
  "features",
]);

const FEATURES_HEADING = "features";

const CALLOUTS = new Set(["note", "warning", "important", "tip", "caution", "example", "see also"]);

const ROOT_POINTER =
  /^(?:(?:as )?defined (?:in|by)|see|refer to)(?: the)?(?: root)? (?:(?:\.\.\/)*GLOSSARY\.md|glossary)\W*$/i;

function plainName(raw: string): string {
  return pipe(
    raw,
    String.replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1"),
    String.replaceAll(/`|\*+|__/g, ""),
    String.replaceAll(/\s+/g, " "),
    String.trim,
    String.replace(/\s*:$/, ""),
  );
}

function termOf(raw: string, definition: string): GlossaryTerm {
  const name = plainName(raw);
  return { key: String.toLowerCase(name), name, definition: String.trim(definition) };
}

function headingOf(line: string): Heading | undefined {
  const marker = Option.getOrUndefined(String.match(HEADING)(line))?.[0];
  if (marker === undefined) {
    return undefined;
  }
  const text = String.replace(/\s+#+\s*$/, "")(String.slice(marker.length)(line));
  return { level: String.trim(marker).length, name: plainName(text) };
}

function boldEntryOf(line: string, startsParagraph: boolean): BoldEntry | undefined {
  const [, bullet, , bold, after] = Option.getOrUndefined(String.match(BOLD_ENTRY)(line)) ?? [];
  if (bold === undefined || after === undefined || (bullet === undefined && !startsParagraph)) {
    return undefined;
  }
  if (!DEFINES.test(after) && !String.endsWith(":")(String.trim(bold))) {
    return undefined;
  }
  return bullet === undefined && CALLOUTS.has(termOf(bold, "").key)
    ? undefined
    : { name: bold, rest: String.replace(DEFINES, "")(after) };
}

function cellsOf(row: string): ReadonlyArray<string> {
  const inner = pipe(row, String.trim, String.replace(/^\|/, ""), String.replace(/(?<!\\)\|$/, ""));
  return Array.map(String.split(inner, CELL_BORDER), String.trim);
}

function definesTerms(header: string): boolean {
  const columns = Array.map(cellsOf(header), (cell) => termOf(cell, "").key);
  return (
    TERM_COLUMNS.has(columns[0] ?? "") ||
    Array.some(columns, (column) => DEFINITION_COLUMNS.has(column))
  );
}

function tableTerms(lines: ReadonlyArray<string>): ReadonlyArray<GlossaryTerm> {
  const terms: Array<GlossaryTerm> = [];
  let isDefinitions = false;
  for (const [index, line] of lines.entries()) {
    if (!String.includes("|")(line)) {
      isDefinitions = false;
      continue;
    }
    const next = lines[index + 1] ?? "";
    if (String.includes("|")(next) && TABLE_SEPARATOR.test(next)) {
      isDefinitions = definesTerms(line);
      continue;
    }
    const [first = "", ...others] = cellsOf(line);
    if (
      String.isNonEmpty(first) &&
      !TABLE_SEPARATOR.test(line) &&
      (isDefinitions || (String.startsWith("|")(line) && BOLD_CELL.test(first)))
    ) {
      terms.push(termOf(first, Array.join(others, " ")));
    }
  }
  return terms;
}

function boldTerms(lines: ReadonlyArray<string>): ReadonlyArray<GlossaryTerm> {
  const terms: Array<GlossaryTerm> = [];
  let open: { readonly name: string; readonly text: Array<string> } | undefined;
  let startsParagraph = true;
  const close = (): void => {
    if (open !== undefined) {
      terms.push(termOf(open.name, Array.join(open.text, " ")));
    }
    open = undefined;
  };
  for (const line of lines) {
    const entry = boldEntryOf(line, startsParagraph);
    const isBlank = String.isEmpty(String.trim(line));
    if (entry !== undefined) {
      close();
      open = { name: entry.name, text: [entry.rest] };
    } else if (isBlank || LIST_ITEM.test(line)) {
      close();
    } else {
      open?.text.push(String.trim(line));
    }
    startsParagraph = isBlank || (entry !== undefined && !LIST_ITEM.test(line));
  }
  close();
  return terms;
}

function sectionsOf(markdown: string): ReadonlyArray<Section> {
  let current: OpenSection = { heading: undefined, lines: [] };
  const sections: Array<Section> = [current];
  for (const line of String.split(stripFencedCodeBlocks(markdown), /\r?\n/)) {
    const heading = headingOf(line);
    if (heading === undefined) {
      current.lines.push(line);
    } else {
      current = { heading, lines: [] };
      sections.push(current);
    }
  }
  return sections;
}

function outsideFeatures(sections: ReadonlyArray<Section>): ReadonlyArray<Section> {
  let isFeatures = false;
  return Array.filter(sections, ({ heading }) => {
    if (heading !== undefined && heading.level <= 2) {
      isFeatures = heading.level === 2 && String.toLowerCase(heading.name) === FEATURES_HEADING;
    }
    return !isFeatures;
  });
}

function headingTerm(section: Section, next: Section | undefined): ReadonlyArray<GlossaryTerm> {
  const { heading, lines } = section;
  const body = String.trim(Array.join(lines, " "));
  if (heading === undefined || heading.level === 1 || String.isEmpty(body)) {
    return [];
  }
  const term = termOf(heading.name, body);
  const holdsSections = (next?.heading?.level ?? 0) > heading.level;
  return holdsSections || SECTION_HEADINGS.has(term.key) ? [] : [term];
}

function glossaryTerms(markdown: string): ReadonlyArray<GlossaryTerm> {
  const sections = outsideFeatures(sectionsOf(markdown));
  return Array.filter(
    Array.flatMap(sections, (section, index) => {
      const entries = [...boldTerms(section.lines), ...tableTerms(section.lines)];
      return entries.length > 0 ? entries : headingTerm(section, sections[index + 1]);
    }),
    ({ key }) => key !== "",
  );
}

function pointsToRoot({ definition }: GlossaryTerm): boolean {
  return pipe(
    definition,
    String.replaceAll(/\[[^\]]*\]\([^)]*GLOSSARY\.md[^)]*\)/g, "GLOSSARY.md"),
    String.replaceAll(/[`*]/g, ""),
    (text) => ROOT_POINTER.test(text),
  );
}

export const redefinedTerms: {
  (rootGlossary: string): (packageGlossary: string) => ReadonlyArray<string>;
  (packageGlossary: string, rootGlossary: string): ReadonlyArray<string>;
} = Function.dual(2, (packageGlossary: string, rootGlossary: string): ReadonlyArray<string> => {
  const canonical = new Set(Array.map(glossaryTerms(rootGlossary), ({ key }) => key));
  const redefined = new Map<string, string>();
  for (const term of glossaryTerms(packageGlossary)) {
    if (canonical.has(term.key) && !redefined.has(term.key) && !pointsToRoot(term)) {
      redefined.set(term.key, term.name);
    }
  }
  return [...redefined.values()];
});
