import { Context, type Effect, type Option } from "effect";

export type Account = {
  readonly id: string;
  readonly name: string;
  readonly ownerEmail: string;
  readonly status: "active" | "closing" | "suspended";
  readonly members: number;
  readonly balanceCents: number;
  readonly renewsAt: number | null;
  readonly closesAt: number | null;
};

export class Accounts extends Context.Service<
  Accounts,
  {
    readonly find: (id: string) => Effect.Effect<Option.Option<Account>>;
    readonly save: (account: Account) => Effect.Effect<void>;
  }
>()("@acme/account/Accounts") {}
