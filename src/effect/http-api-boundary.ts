import { Array, Option, String } from "effect";
import { collectImports, effectNames, httpStatusProperty } from "./http-api-errors.ts";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { memberAccess, propertyName } from "./rule.ts";
import type { ScopedFile } from "./scope.ts";
import {
  describeWorkspace,
  moduleLoadListeners,
  SCOPE_OPTION_SCHEMA,
  scopedProductionFile,
} from "./scope.ts";

const DECLARATIONS: ReadonlySet<string> = new Set([
  "HttpApi",
  "HttpApiGroup",
  "HttpApiEndpoint",
  "HttpApiError",
  "HttpApiSchema",
  "HttpApiBuilder",
  "HttpApiMiddleware",
  "HttpApiSecurity",
  "HttpApiSwagger",
  "HttpApiScalar",
]);

const HTTP_API_MODULES: ReadonlySet<string> = new Set([
  "effect/http-api",
  "effect/unstable/httpapi",
]);

const MIXED_MODULE = "@effect/platform";

const BELOW_SHELL_KINDS: ReadonlySet<string> = new Set(["domain", "vendor", "platform"]);

function isBelowShell({ scope, workspace }: ScopedFile): boolean {
  return (
    BELOW_SHELL_KINDS.has(workspace.kind) ||
    (workspace.kind === "shared" &&
      workspace.wire !== true &&
      Array.some(scope.workspaces, ({ wire }) => wire === true))
  );
}

function declarationModule(source: string): string | undefined {
  const slash = Option.getOrElse(String.lastIndexOf("/")(source), () => -1);
  const parent = String.slice(0, slash)(source);
  const name = String.slice(slash + 1)(source);
  return (HTTP_API_MODULES.has(parent) || parent === MIXED_MODULE) && DECLARATIONS.has(name)
    ? name
    : undefined;
}

export const noHttpApiBelowShell: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow HTTP API declarations (HttpApi, HttpApiGroup, HttpApiEndpoint, HttpApiError, HttpApiSchema, HttpApiBuilder, HttpApiMiddleware, HttpApiSecurity, HttpApiSwagger, HttpApiScalar) and httpApiStatus error annotations in domain, vendor, and platform packages outside the effect pack's hosts, and in shared packages without `wire: true` once any package declares it.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedProductionFile(context.options, context.filename);
    if (file === undefined || !isBelowShell(file)) {
      return {};
    }
    const schema = effectNames("Schema");
    const namespaces = new Set<string>();
    const report = (node: AstNode, use: string): void => {
      context.report({
        node,
        message: effectMessage(
          `${describeWorkspace(file)} must not ${use}.`,
          "starship-effect/no-http-api-below-shell",
        ),
      });
    };
    const loads = moduleLoadListeners(({ node, source, names }) => {
      const declaration = declarationModule(source);
      if (declaration !== undefined) {
        report(node, `load the HTTP API module \`${declaration}\``);
        return;
      }
      if (!HTTP_API_MODULES.has(source) && source !== MIXED_MODULE) {
        return;
      }
      if (names === undefined && source !== MIXED_MODULE) {
        report(node, `load every HTTP API declaration from "${source}"`);
      }
      for (const { node: specifier, name, local } of names ?? []) {
        if (name !== undefined && DECLARATIONS.has(name)) {
          report(specifier, `load the HTTP API declaration \`${name}\` from "${source}"`);
        } else if ((name === undefined || name === "default") && local !== undefined) {
          namespaces.add(local);
        }
      }
    });
    const checkClass = (node: AstNode): void => {
      const status = httpStatusProperty(node.superClass, schema);
      if (status !== undefined) {
        report(
          status,
          `declare \`httpApiStatus\` on \`${propertyName(node.id) ?? "an error class"}\``,
        );
      }
    };
    return {
      ...loads,
      ImportDeclaration(node) {
        collectImports(node, schema);
        loads.ImportDeclaration(node);
      },
      MemberExpression(node) {
        const access = memberAccess(node);
        if (access !== undefined && namespaces.has(access.obj) && DECLARATIONS.has(access.prop)) {
          report(node, `use the HTTP API declaration \`${access.obj}.${access.prop}\``);
        }
      },
      ClassDeclaration: checkClass,
      ClassExpression: checkClass,
    };
  },
};
