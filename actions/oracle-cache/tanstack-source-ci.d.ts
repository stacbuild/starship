declare module "@tanstack-source/ci" {
  export type StepContext = {
    readonly workspace: string;
  };

  export type Step = {
    readonly name: string;
    readonly do: (ctx: StepContext) => Promise<void>;
  };

  export type CacheOptions = {
    readonly key: string;
    readonly paths: ReadonlyArray<string>;
    readonly restoreKeys?: ReadonlyArray<string>;
  };

  export function cache(options: CacheOptions): Step;
}
