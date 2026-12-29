export type ScheduledJob<TResult> = {
  readonly id: string;
  readonly cron: string;
  readonly run: () => Promise<TResult>;
};
