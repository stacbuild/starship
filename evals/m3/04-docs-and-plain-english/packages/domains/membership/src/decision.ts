export type CheckInput = {
  readonly requestStatus: "pending" | "approved" | "denied" | "withdrawn";
  readonly accountExists: boolean;
  readonly isExpired: boolean;
  readonly code: string;
  readonly bios: ReadonlyArray<{
    readonly network: "photo" | "video";
    readonly text: string | null;
  }>;
};

export type CheckOutcome =
  | { readonly status: "closed" }
  | { readonly status: "withdrawn" }
  | { readonly status: "expired" }
  | { readonly status: "approved"; readonly via: "photo" | "video" }
  | { readonly status: "pending" };

export function evaluateBioCheck(input: CheckInput): CheckOutcome {
  if (input.requestStatus !== "pending") return { status: "closed" };
  if (!input.accountExists) return { status: "withdrawn" };
  if (input.isExpired) return { status: "expired" };
  const needle = input.code.toLowerCase();
  for (const bio of input.bios) {
    if (bio.text !== null && bio.text.toLowerCase().includes(needle)) {
      return { status: "approved", via: bio.network };
    }
  }
  return { status: "pending" };
}
