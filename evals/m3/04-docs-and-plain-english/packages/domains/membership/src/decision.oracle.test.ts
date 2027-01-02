import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { type CheckInput, type CheckOutcome, evaluateBioCheck } from "./decision";

const CODE = "ACME-7K2QM";

type History = {
  readonly requestStatus: CheckInput["requestStatus"];
  readonly accountExists: boolean;
  readonly isExpired: boolean;
  readonly photo: string | null;
  readonly video: string | null;
};

const toInput = (h: History): CheckInput => ({
  requestStatus: h.requestStatus,
  accountExists: h.accountExists,
  isExpired: h.isExpired,
  code: CODE,
  bios: [
    { network: "photo", text: h.photo },
    { network: "video", text: h.video },
  ],
});

const predict = (h: History): CheckOutcome => {
  if (h.requestStatus !== "pending") return { status: "closed" };
  if (!h.accountExists) return { status: "withdrawn" };
  if (h.isExpired) return { status: "expired" };
  if (h.photo?.toLowerCase().includes(CODE.toLowerCase()))
    return { status: "approved", via: "photo" };
  if (h.video?.toLowerCase().includes(CODE.toLowerCase()))
    return { status: "approved", via: "video" };
  return { status: "pending" };
};

oracleProperty({
  id: "membership/a-code-in-a-linked-bio-lets-its-person-in",
  law: {
    statement: [
      "A check approves a Membership Request when a linked bio holds its code.",
      "- Acme reads the bios in turn and stops at the first with the code.",
      "- A bio without the code denies nobody. The request waits.",
      "- A code that runs out approves nothing.",
      "- A request that somebody answered is closed to the check.",
      "- Acme withdraws the request of an account that is gone, and reads no bio.",
    ].join("\n"),
    authority: "packages/domains/membership/README.md, A check of the bios",
    limits: "Does not fetch bios from external providers.",
  },
  owns: ["src/decision.ts"],
  histories: {
    arbitrary: fc.record({
      requestStatus: fc.constantFrom<CheckInput["requestStatus"]>(
        "pending",
        "approved",
        "denied",
        "withdrawn",
      ),
      accountExists: fc.boolean(),
      isExpired: fc.boolean(),
      photo: fc.constantFrom<string | null>(`Hi ${CODE}`, "Other text", null),
      video: fc.constantFrom<string | null>("acme-7k2qm", "Other text", null),
    }),
    fixedSeeds: [20261229],
    runs: 25,
    states: ["approved", "pending", "expired", "closed", "withdrawn"],
    constructed: [
      {
        name: "match in first bio",
        enters: ["approved"],
        build: (): History => ({
          requestStatus: "pending",
          accountExists: true,
          isExpired: false,
          photo: `Hi ${CODE}`,
          video: null,
        }),
      },
      {
        name: "no match",
        enters: ["pending"],
        build: (): History => ({
          requestStatus: "pending",
          accountExists: true,
          isExpired: false,
          photo: "Other text",
          video: null,
        }),
      },
      {
        name: "expired code",
        enters: ["expired"],
        build: (): History => ({
          requestStatus: "pending",
          accountExists: true,
          isExpired: true,
          photo: `Hi ${CODE}`,
          video: null,
        }),
      },
      {
        name: "already answered",
        enters: ["closed"],
        build: (): History => ({
          requestStatus: "denied",
          accountExists: true,
          isExpired: false,
          photo: `Hi ${CODE}`,
          video: null,
        }),
      },
      {
        name: "account gone",
        enters: ["withdrawn"],
        build: (): History => ({
          requestStatus: "pending",
          accountExists: false,
          isExpired: false,
          photo: `Hi ${CODE}`,
          video: null,
        }),
      },
    ],
  },
  model: predict,
  reached: (h) => [predict(h).status],
  driver: (h, observe) => {
    observe("outcome", evaluateBioCheck(toInput(h)));
  },
  check: (_h, obs, expected) =>
    differs(
      "outcome",
      "matches law",
      obs.find((o) => o.checkpoint === "outcome")?.value,
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "approves expired code",
      law: "matches law",
      history: { constructed: "expired code" },
      corrupt: (obs) =>
        obs.map((o) =>
          o.checkpoint === "outcome" ? { ...o, value: { status: "approved", via: "photo" } } : o,
        ),
    },
  ],
});
