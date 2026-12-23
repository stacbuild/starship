declare const self: Worker;

declare module "starship-engine:framework" {
  export * from "@tanstack/oracles";
}

declare module "starship-engine:typescript-subset" {
  import type { SubsetCompiler } from "@tanstack/oracles/oracle-gaps/typescript";
  const compiler: SubsetCompiler;
  export default compiler;
}

declare module "starship-engine:typescript" {
  import type { FullCompiler } from "@tanstack/oracles/oracle-gaps/typescript";
  const compiler: FullCompiler;
  export default compiler;
}

declare module "starship-engine:installed-modules" {
  export type InstalledModule = object;
  export const installedModules: ReadonlyMap<string, () => Promise<InstalledModule>>;
}
