import { Array, Function, Predicate, Result, Schema, String } from "effect";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { glossaryPath, needsGlossaryDoc } from "../context/index.ts";
import { compilePolicy } from "../core/index.ts";
import type { DiscoveredWorkspace } from "../dag/index.ts";
import { discoverWorkspaces, loadStarshipConfig, STARSHIP_CONFIG_FILE } from "../dag/index.ts";
import { CLAUDE_FILE, claudeLoadsAgents } from "./agents-import.ts";
import { ignoreSkillDirectories } from "./formatter-ignore.ts";
import { PACKAGE_ROOT, SCHEMAS_DIR } from "./package-root.ts";
import type { CliResult } from "./result.ts";
import { syncStarshipSkills } from "./skills.ts";

export type RunInitOptions = {
  readonly force?: boolean;
};

type Rendered = {
  readonly content: string;
  readonly note?: string;
};

type RenderInput = {
  readonly template: string;
  readonly root: string;
  readonly destPath: string;
};

type TemplateTarget = {
  readonly dest: string;
  readonly template?: string;
  readonly render: (input: RenderInput) => Rendered;
};

const TEMPLATES_DIR = join(PACKAGE_ROOT, "templates");

const INSTALLED_SCHEMAS_DIR = "node_modules/@stacbuild/starship/schemas";

const PACKAGE_GLOSSARY_TEMPLATE = "DOMAIN-GLOSSARY.md";

const INIT_KIND = "tooling";

const EMPTY_PACKAGES = "    packages: {},\n";

const FORMAT_NOTE =
  "Starship wrote the created files in its own format; run `bun fmt` before `starship check`, which fails on an unformatted file.";

function relativeSchemaUrl(fromFile: string, schemaPath: string): string {
  const rel = String.replaceAll("\\", "/")(relative(dirname(fromFile), schemaPath));
  return String.startsWith(".")(rel) ? rel : `./${rel}`;
}

function schemaPathFor(root: string, schema: string): string {
  const installed = join(root, INSTALLED_SCHEMAS_DIR, schema);
  return existsSync(installed) ? installed : join(SCHEMAS_DIR, schema);
}

function withSchema(placeholder: string, schema: string): TemplateTarget["render"] {
  return ({ template, root, destPath }) => ({
    content: String.replace(
      placeholder,
      relativeSchemaUrl(destPath, schemaPathFor(root, schema)),
    )(template),
  });
}

function verbatim({ template }: RenderInput): Rendered {
  return { content: template };
}

function packageDeclarations(workspaces: ReadonlyArray<DiscoveredWorkspace>): string {
  if (workspaces.length === 0) {
    return EMPTY_PACKAGES;
  }
  return Array.join(
    [
      "    packages: {",
      ...Array.map(
        workspaces,
        (workspace) =>
          `      ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(workspace.name))}: { kind: "${INIT_KIND}" },`,
      ),
      "    },",
      "",
    ],
    "\n",
  );
}

function declareWorkspaces({ template, root }: RenderInput): Rendered {
  const { workspaces } = discoverWorkspaces(root);
  const content = String.replace(EMPTY_PACKAGES, packageDeclarations(workspaces))(template);
  return workspaces.length === 0
    ? { content }
    : {
        content,
        note: `declares ${workspaces.length} workspace(s) as kind "${INIT_KIND}"; change each to its real kind`,
      };
}

const TEMPLATE_TARGETS: ReadonlyArray<TemplateTarget> = [
  {
    dest: "sunsets.yaml",
    render: withSchema("__STARSHIP_SUNSETS_SCHEMA__", "sunsets.schema.json"),
  },
  {
    dest: "papercuts.yaml",
    render: withSchema("__STARSHIP_PAPERCUTS_SCHEMA__", "papercuts.schema.json"),
  },
  { dest: STARSHIP_CONFIG_FILE, render: declareWorkspaces },
  { dest: "AGENTS.md", render: verbatim },
  { dest: CLAUDE_FILE, render: verbatim },
  { dest: "CONTEXT-MAP.md", render: verbatim },
  { dest: "GLOSSARY.md", render: verbatim },
];

function packageGlossaryTargets(root: string): ReadonlyArray<TemplateTarget> {
  const config = loadStarshipConfig(root);
  if (Result.isFailure(config)) {
    return [];
  }
  const { workspaces } = compilePolicy(
    config.success,
    Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir })),
  );
  const missing = Array.filter(
    Array.map(Array.filter(workspaces, needsGlossaryDoc), (workspace) => glossaryPath(workspace)),
    (dest) => !existsSync(join(root, dest)),
  );
  return Array.map(missing, (dest) => ({
    dest,
    template: PACKAGE_GLOSSARY_TEMPLATE,
    render: verbatim,
  }));
}

export const runInit: {
  (options?: RunInitOptions): (root: string) => CliResult;
  (root: string, options?: RunInitOptions): CliResult;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (root: string, options: RunInitOptions = {}): CliResult => {
    const lines: Array<string> = [];
    const keepsConfig = options.force !== true && existsSync(join(root, STARSHIP_CONFIG_FILE));
    let created = 0;
    const write = (target: TemplateTarget): void => {
      const destPath = join(root, target.dest);
      if (target.dest === CLAUDE_FILE && claudeLoadsAgents(root)) {
        lines.push(`- skipped ${target.dest} (AGENTS.md is already loaded)`);
        return;
      }
      if (existsSync(destPath) && options.force !== true) {
        lines.push(`- skipped ${target.dest} (already exists; pass --force to overwrite)`);
        return;
      }
      mkdirSync(dirname(destPath), { recursive: true });
      const rendered = target.render({
        template: readFileSync(join(TEMPLATES_DIR, target.template ?? target.dest), "utf8"),
        root,
        destPath,
      });
      writeFileSync(destPath, rendered.content);
      created++;
      lines.push(
        `✓ created ${target.dest}${rendered.note === undefined ? "" : ` (${rendered.note})`}`,
      );
    };
    Array.forEach(TEMPLATE_TARGETS, write);
    Array.forEach(keepsConfig ? packageGlossaryTargets(root) : [], write);
    lines.push(
      ...syncStarshipSkills(root, options.force === true),
      ...ignoreSkillDirectories(root),
    );
    if (created > 0) {
      lines.push(FORMAT_NOTE);
    }
    return { exitCode: 0, stdout: `${Array.join(lines, "\n")}\n`, stderr: "" };
  },
);
