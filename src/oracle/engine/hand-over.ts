export const NOT_FOR_ENGINE = 78;

export const STALE_ENGINE = 79;

export class HandOver extends Error {
  readonly stale: boolean;

  constructor(reason: string, stale = false) {
    super(reason);
    this.stale = stale;
  }
}

const reasons = new Map<string, string>();
let owner = "";

export const enterOwner = (entered: string): void => {
  owner = entered;
};

export const handOverReason = (): string | undefined => reasons.get(owner);

export const handOver = (reason: string): never => {
  if (!reasons.has(owner)) {
    reasons.set(owner, reason);
  }
  throw new HandOver(reason);
};

export const isHandOver = (error: unknown): error is HandOver =>
  Error.isError(error) && "stale" in error;
