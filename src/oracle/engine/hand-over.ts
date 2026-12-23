export const NOT_FOR_ENGINE = 78;

export const STALE_ENGINE = 79;

export class HandOver extends Error {
  readonly stale: boolean;

  constructor(reason: string, stale = false) {
    super(reason);
    this.stale = stale;
  }
}

let firstReason: string | undefined;

export const handOverReason = (): string | undefined => firstReason;

export const handOver = (reason: string): never => {
  firstReason ??= reason;
  throw new HandOver(reason);
};

export const isHandOver = (error: unknown): error is HandOver =>
  Error.isError(error) && "stale" in error;
