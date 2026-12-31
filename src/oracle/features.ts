import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Array, Function, Option, String } from "effect";
import type { AstNode } from "./ast.ts";
import { constLookupOf, lawFeatureOf, lawIdOf, oraclePropertyCalls } from "./law-calls.ts";
import { discoverOracleFiles } from "./package-files.ts";
import { siblingLaws } from "./package-laws.ts";
import type { OracleWorkspace } from "./workspaces.ts";
import { owningWorkspace, rootRelative } from "./workspaces.ts";

export type GlossaryFeature = {
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  readonly line: number;
};

type GlossaryFeatures = {
  readonly found: boolean;
  readonly features: ReadonlyArray<GlossaryFeature>;
  readonly problems: ReadonlyArray<string>;
};

type PackageFeatures = GlossaryFeatures & {
  readonly ownerDir: string;
  readonly glossaryPath: string;
};

type Heading = { readonly level: number; readonly name: string; readonly line: number };

const GLOSSARY_FILE = "GLOSSARY.md";

const FEATURES_HEADING = /^features\s*:?$/i;

const FEATURES_LEVEL = 2;

const FEATURE_LEVEL = 3;

const HEADING = /^(#{1,6})(?:\s+(.*))?$/;

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

const NOT_A_PARAGRAPH = /^\s*(?:[-*+]\s|\d+[.)]\s|\||>|<!--|(?:[-*_]\s*){3,}$)/;

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const ORACLE_SUFFIX = /\.oracle\.test\..+$/;

function plainText(markdown: string): string {
  return String.trim(
    String.replaceAll(/`|\*+|__/g, "")(String.replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")(markdown)),
  );
}

export function featureSlug(heading: string): string {
  const letters = String.replaceAll(
    /[\p{M}'"\u2018\u2019\u201c\u201d]/gu,
    "",
  )(String.normalize("NFKD")(plainText(heading)));
  return String.replaceAll(
    /^-+|-+$/g,
    "",
  )(String.replaceAll(/[^a-z0-9]+/g, "-")(String.toLowerCase(letters)));
}

function linesOutsideFences(markdown: string): ReadonlyArray<string> {
  let open: string | undefined;
  return Array.map(String.split(markdown, /\r?\n/), (line) => {
    const [, fence, info = ""] = Option.getOrUndefined(String.match(FENCE)(line)) ?? [];
    if (open === undefined) {
      open = fence;
      return fence === undefined ? line : "";
    }
    if (
      fence !== undefined &&
      String.startsWith(open)(fence) &&
      String.isEmpty(String.trim(info))
    ) {
      open = undefined;
    }
    return "";
  });
}

function headingsOf(lines: ReadonlyArray<string>): ReadonlyArray<Heading> {
  return Array.flatMap(lines, (line, index) => {
    const [, marker, text = ""] = Option.getOrUndefined(String.match(HEADING)(line)) ?? [];
    return marker === undefined
      ? []
      : [
          {
            level: marker.length,
            name: plainText(String.replace(/(?:^|\s+)#+\s*$/, "")(text)),
            line: index + 1,
          },
        ];
  });
}

const isBlank = (line: string): boolean => String.isEmpty(String.trim(line));

function summaryOf(lines: ReadonlyArray<string>): string {
  const paragraph = Array.takeWhile(
    Array.dropWhile(lines, isBlank),
    (line) => !isBlank(line) && !NOT_A_PARAGRAPH.test(line),
  );
  return Array.join(Array.map(paragraph, String.trim), " ");
}

function headingProblem(
  feature: GlossaryFeature,
  earlier: GlossaryFeature | undefined,
): string | undefined {
  const { slug, name, line } = feature;
  if (!/^[a-z]/.test(slug)) {
    return `line ${line}: the feature heading "### ${name}" gives no slug, because a slug starts with a letter from a to z`;
  }
  return earlier === undefined
    ? undefined
    : `line ${line}: "### ${name}" has the slug "${slug}", which "### ${earlier.name}" on line ${earlier.line} already has`;
}

export function parseGlossaryFeatures(markdown: string): GlossaryFeatures {
  const lines = linesOutsideFences(markdown);
  const headings = headingsOf(lines);
  const features = new Map<string, GlossaryFeature>();
  const problems: Array<string> = [];
  let found = false;
  let isInside = false;
  for (const [index, { level, name, line }] of headings.entries()) {
    if (level <= FEATURES_LEVEL) {
      isInside = level === FEATURES_LEVEL && FEATURES_HEADING.test(name);
      found ||= isInside;
    }
    if (!isInside || level !== FEATURE_LEVEL) {
      continue;
    }
    const next = headings[index + 1]?.line ?? lines.length + 1;
    const summary = summaryOf(lines.slice(line, next - 1));
    const feature = { slug: featureSlug(name), name, summary, line };
    const problem = headingProblem(feature, features.get(feature.slug));
    if (problem === undefined) {
      features.set(feature.slug, feature);
    } else {
      problems.push(problem);
    }
    if (String.isEmpty(summary)) {
      problems.push(`line ${line}: "### ${name}" has no one-sentence summary paragraph below it`);
    }
  }
  return { found, features: [...features.values()], problems };
}

const glossaryOf = (dir: string): string =>
  dir === "." ? GLOSSARY_FILE : `${dir}/${GLOSSARY_FILE}`;

export const resolvePackageFeatures: {
  (
    workspace: OracleWorkspace,
    workspaces: ReadonlyArray<OracleWorkspace>,
  ): (root: string) => PackageFeatures;
  (
    root: string,
    workspace: OracleWorkspace,
    workspaces: ReadonlyArray<OracleWorkspace>,
  ): PackageFeatures;
} = Function.dual(
  3,
  (
    root: string,
    workspace: OracleWorkspace,
    workspaces: ReadonlyArray<OracleWorkspace>,
  ): PackageFeatures => {
    const source = workspace.featuresFrom;
    const owner =
      source === undefined
        ? workspace
        : Option.getOrUndefined(Array.findFirst(workspaces, ({ name }) => name === source));
    const ownerDir = (owner ?? workspace).dir;
    const glossaryPath = glossaryOf(ownerDir);
    if (owner === undefined) {
      return {
        ownerDir,
        glossaryPath,
        found: false,
        features: [],
        problems: [
          `${workspace.name} has featuresFrom ${source}, which is not a declared workspace`,
        ],
      };
    }
    const path = join(root, glossaryPath);
    const parsed = parseGlossaryFeatures(existsSync(path) ? readFileSync(path, "utf8") : "");
    return { ownerDir, glossaryPath, ...parsed };
  },
);

type FeatureFinding = { readonly node: AstNode; readonly detail: string };

type FeatureFileInput = {
  readonly root: string;
  readonly workspaces: ReadonlyArray<OracleWorkspace>;
  readonly filename: string;
  readonly program: AstNode;
};

const FORMAT = "`### <Feature Name>` with a one-sentence summary below it";

function glossaryProblems(
  root: string,
  { glossaryPath, found, features, problems }: PackageFeatures,
): ReadonlyArray<string> {
  if (problems.length > 0) {
    return Array.map(problems, (problem) => `${glossaryPath}: ${problem}.`);
  }
  if (!existsSync(join(root, glossaryPath))) {
    return [
      `${glossaryPath} does not exist. Its ## Features section lists each feature as ${FORMAT}.`,
    ];
  }
  if (!found) {
    return [`${glossaryPath} has no ## Features section. List each feature there as ${FORMAT}.`];
  }
  return features.length === 0
    ? [`The ## Features section of ${glossaryPath} is empty. List each feature as ${FORMAT}.`]
    : [];
}

const quoted = (items: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(items, (item) => `"${item}"`),
    ", ",
  );

type FileLaw = {
  readonly node: AstNode;
  readonly id: string | undefined;
  readonly feature: ReturnType<typeof lawFeatureOf>;
};

function lawsOf(program: AstNode): ReadonlyArray<FileLaw> {
  const lookup = constLookupOf(program);
  return Array.map(oraclePropertyCalls(program), (node) => ({
    node,
    id: lawIdOf(node.arguments?.[0], lookup),
    feature: lawFeatureOf(node, lookup),
  }));
}

const validFeature = ({ feature }: FileLaw, slugs: ReadonlyArray<string>): string | undefined =>
  feature.kind === "found" && slugs.includes(feature.text) ? feature.text : undefined;

const nameOf = ({ id }: FileLaw): string => (id === undefined ? "This law" : `Law "${id}"`);

function featureProblem(law: FileLaw, known: string): FeatureFinding {
  const { feature, node } = law;
  return feature.kind === "absent"
    ? { node, detail: `${nameOf(law)} has no law.feature. ${known}` }
    : feature.kind === "unknown"
      ? {
          node: feature.node,
          detail: `${nameOf(law)} has a law.feature that is not static text. Write it as a string in this file. ${known}`,
        }
      : {
          node: feature.node,
          detail: `${nameOf(law)} has law.feature "${feature.text}", which is not a feature. ${known}`,
        };
}

function idProblem({ id, node }: FileLaw, feature: string): ReadonlyArray<FeatureFinding> {
  const prefix = `${feature}.`;
  if (id === undefined) {
    return [
      { node, detail: `This law has no static id. Write it as "${prefix}<slug>" in this file.` },
    ];
  }
  if (String.startsWith(prefix)(id) && KEBAB.test(String.slice(prefix.length)(id))) {
    return [];
  }
  const slug = featureSlug(String.replace(/^.*[./]/, "")(id));
  return [
    {
      node,
      detail: `Law id "${id}" is not "${prefix}<slug>", where <slug> is lowercase kebab-case. Write it as "${prefix}${String.isEmpty(slug) ? "<slug>" : slug}".`,
    },
  ];
}

function fileFindings(
  { filename, program }: FeatureFileInput,
  { glossaryPath, features }: PackageFeatures,
  laws: ReadonlyArray<FileLaw>,
): ReadonlyArray<FeatureFinding> {
  const file = basename(filename);
  const slugs = Array.map(features, ({ slug }) => slug);
  const known = `${glossaryPath} lists the features ${quoted(slugs)}.`;
  const suffix = Option.getOrUndefined(String.match(ORACLE_SUFFIX)(file))?.[0] ?? "";
  const [head = "", ...parts] = String.split(String.replace(ORACLE_SUFFIX, "")(file), ".");
  const named = slugs.includes(head) ? head : undefined;
  const isNamed = named !== undefined && parts.length <= 1 && Array.every(parts, String.isNonEmpty);
  const expected =
    named ??
    Option.getOrUndefined(
      Array.findFirst(laws, (law) => validFeature(law, slugs) !== undefined).pipe(
        Option.flatMapNullishOr((law) => validFeature(law, slugs)),
      ),
    );
  const example = expected === undefined ? "" : `, such as ${expected}${suffix}`;
  return [
    ...(isNamed
      ? []
      : [
          {
            node: program,
            detail: `An oracle file is named <feature>${suffix} or <feature>.<part>${suffix}${example}, and ${file} is not. ${known}`,
          },
        ]),
    ...Array.flatMap(laws, (law): ReadonlyArray<FeatureFinding> => {
      const feature = validFeature(law, slugs);
      if (feature === undefined) {
        return [featureProblem(law, known)];
      }
      return [
        ...idProblem(law, feature),
        ...(feature === expected
          ? []
          : [
              {
                node: law.node,
                detail: `${nameOf(law)} has law.feature "${feature}", but ${file} holds the laws of "${expected}". Move the law to ${feature}${suffix}.`,
              },
            ]),
      ];
    }),
  ];
}

function unusedFindings(
  { root, workspaces, filename, program }: FeatureFileInput,
  { ownerDir, glossaryPath, features }: PackageFeatures,
  laws: ReadonlyArray<FileLaw>,
): ReadonlyArray<FeatureFinding> {
  const [first] = discoverOracleFiles(join(root, ownerDir));
  const reporter = ownerDir === "." ? first : `${ownerDir}/${first}`;
  if (first !== undefined && reporter !== rootRelative(root, filename)) {
    return [];
  }
  const owner = Option.getOrUndefined(Array.findFirst(workspaces, ({ dir }) => dir === ownerDir));
  const users = Array.filter(
    workspaces,
    ({ dir, featuresFrom }) =>
      dir === ownerDir || (featuresFrom !== undefined && featuresFrom === owner?.name),
  );
  const used = new Set([
    ...Array.map(laws, ({ feature }) => (feature.kind === "found" ? feature.text : undefined)),
    ...Array.flatMap(users, ({ dir }) =>
      Array.map(siblingLaws(join(root, dir), filename), ({ feature }) => feature),
    ),
  ]);
  return Array.flatMap(features, ({ slug, name, line }) =>
    used.has(slug)
      ? []
      : [
          {
            node: program,
            detail: `${glossaryPath}:${line} lists the feature "### ${name}", but no law has law.feature "${slug}". Write its law or delete the feature.`,
          },
        ],
  );
}

export function featureFindings(input: FeatureFileInput): ReadonlyArray<FeatureFinding> {
  const { root, workspaces, filename, program } = input;
  const workspace = owningWorkspace(workspaces, rootRelative(root, filename));
  if (workspace === undefined) {
    return [];
  }
  const resolved = resolvePackageFeatures(root, workspace, workspaces);
  const problems = Array.map(glossaryProblems(root, resolved), (detail) => ({
    node: program,
    detail,
  }));
  if (resolved.features.length === 0) {
    return problems;
  }
  const laws = lawsOf(program);
  return [
    ...problems,
    ...fileFindings(input, resolved, laws),
    ...unusedFindings(input, resolved, laws),
  ];
}
