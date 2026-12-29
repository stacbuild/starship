import { Context, type Effect, type Option, Schema } from "effect";

export type VerificationChannel = {
  readonly network: "photo" | "video";
  readonly handle: string;
};

export type MembershipRequestRow = {
  readonly id: string;
  readonly orgId: string;
  readonly memberId: string | null;
  readonly status: "pending" | "approved" | "denied" | "expired" | "withdrawn";
  readonly verificationCode: string | null;
  readonly verificationChannels: ReadonlyArray<VerificationChannel> | null;
  readonly verificationExpiresAt: string | null;
};

export class ProfileUnread extends Schema.TaggedError<
  ProfileUnread,
  { readonly brand: unique symbol }
>()("ProfileUnread", {
  retryable: Schema.Boolean,
  cause: Schema.Defect(),
}) {}

export class PublicProfiles extends Context.Service<
  PublicProfiles,
  {
    readonly readBio: (channel: VerificationChannel) => Effect.Effect<string | null, ProfileUnread>;
  }
>()("@acme/membership/PublicProfiles") {}

export class MembershipRequests extends Context.Service<
  MembershipRequests,
  {
    readonly find: (id: string) => Effect.Effect<Option.Option<MembershipRequestRow>>;
    readonly revoke: (id: string) => Effect.Effect<void>;
    readonly approve: (
      id: string,
      by: { readonly verifiedVia: "photo" | "video"; readonly code: string },
    ) => Effect.Effect<boolean>;
    readonly expire: (id: string) => Effect.Effect<"expired" | "manual" | "closed">;
  }
>()("@acme/membership/MembershipRequests") {}

export class MemberAccounts extends Context.Service<
  MemberAccounts,
  {
    readonly exists: (memberId: string) => Effect.Effect<boolean>;
  }
>()("@acme/membership/MemberAccounts") {}
