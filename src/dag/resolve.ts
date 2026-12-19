export type DependencyTarget =
  | { readonly kind: "workspace"; readonly name: string }
  | { readonly kind: "missing"; readonly name: string }
  | { readonly kind: "external" };

export type DependencySpec = {
  readonly name: string;
  readonly spec: string;
};

export type WorkspaceLookup = {
  readonly names: ReadonlySet<string>;
  readonly byCanonicalDir: ReadonlyMap<string, string>;
  readonly canonicalize: (path: string) => string | undefined;
};

const WORKSPACE_ALIAS = /^workspace:((?:@[^/@\s]+\/)?[^/@\s]+)@(.*)$/;

const PATH_PROTOCOL = /^(?:file|link):(?:\/\/)?/;

function pathSpec(spec: string): string | undefined {
  if (PATH_PROTOCOL.test(spec)) {
    return spec.replace(PATH_PROTOCOL, "");
  }
  return spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/") ? spec : undefined;
}

export function resolveDependency(
  dependency: DependencySpec,
  lookup: WorkspaceLookup,
): DependencyTarget {
  const alias = WORKSPACE_ALIAS.exec(dependency.spec);
  if (alias?.[1] !== undefined) {
    return lookup.names.has(alias[1])
      ? { kind: "workspace", name: alias[1] }
      : { kind: "missing", name: alias[1] };
  }
  const path = pathSpec(dependency.spec);
  if (path !== undefined) {
    const canonical = lookup.canonicalize(path);
    const name = canonical === undefined ? undefined : lookup.byCanonicalDir.get(canonical);
    return name === undefined ? { kind: "external" } : { kind: "workspace", name };
  }
  if (dependency.spec.startsWith("npm:")) {
    return { kind: "external" };
  }
  if (lookup.names.has(dependency.name)) {
    return { kind: "workspace", name: dependency.name };
  }
  return dependency.spec.startsWith("workspace:")
    ? { kind: "missing", name: dependency.name }
    : { kind: "external" };
}
