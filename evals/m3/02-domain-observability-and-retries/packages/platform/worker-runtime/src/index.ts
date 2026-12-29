export type StepTools = {
  readonly run: <A>(id: string, fn: () => Promise<A>) => Promise<A>;
  readonly sleep: (id: string, ms: number) => Promise<void>;
};

export type JobContext<TData> = {
  readonly event: { readonly data: TData };
  readonly step: StepTools;
  readonly attempt: number;
};

export type WorkerFunction<TData, TResult> = {
  readonly id: string;
  readonly triggerEvent: string;
  readonly retries: number;
  readonly handler: (ctx: JobContext<TData>) => Promise<TResult>;
};
