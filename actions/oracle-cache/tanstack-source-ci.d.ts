declare module "@tanstack-source/ci" {
  export type AfterJobOptions = {
    readonly name?: string;
    readonly always?: boolean;
  };

  export type AfterJob = (
    run: (ctx: StepContext) => Promise<void> | void,
    options?: AfterJobOptions,
  ) => void;

  export type StepContext = {
    readonly workspace: string;
    readonly afterJob: AfterJob;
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
