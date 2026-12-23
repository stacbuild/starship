type RefusedCall = { readonly call: string; readonly fix: string };

let refused: RefusedCall | undefined;

export const forgetRefusedCall = (): void => {
  refused = undefined;
};

export const refusedCall = (): RefusedCall | undefined => refused;

export const refuseCall = (call: string, fix: string): never => {
  refused ??= { call, fix };
  throw new Error(`an oracle ${call}`);
};
