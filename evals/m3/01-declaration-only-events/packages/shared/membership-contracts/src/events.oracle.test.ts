import { differs, oracleProperty, pass } from "@stacbuild/starship/oracle";
import {
  membershipVerificationCheckRequestedEvent,
  membershipVerificationStartedEvent,
} from "./events";

type Case = { readonly of: "start" | "check-now" };
const REQUEST = "0f3b8a52-7c1e-4d7a-9a53-2f6f5c1f7a10";

oracleProperty({
  id: "membership-contracts/a-check-is-asked-for-by-two-events",
  law: {
    statement: [
      "Two events ask the worker to look for a verification code.",
      "- One starts a request's check, and names the request and its code.",
      "- The other asks for a check now, and names the request alone.",
    ].join("\n"),
    authority: "packages/shared/membership-contracts/GLOSSARY.md",
    limits: "Does not say when the domain sends an event or what the worker does with it.",
  },
  owns: ["src/events.ts"],
  histories: [{ of: "start" }, { of: "check-now" }] satisfies readonly Case[],
  label: ({ of }) => of,
  model: ({ of }) =>
    of === "check-now"
      ? { name: "membership-request/verification.check-requested", data: { requestId: REQUEST } }
      : {
          name: "membership-request/verification.started",
          data: { requestId: REQUEST, code: "ACME-4F7K2" },
        },
  driver: ({ of }, observe) => {
    const { name, data } =
      of === "check-now"
        ? membershipVerificationCheckRequestedEvent.create({ requestId: REQUEST })
        : membershipVerificationStartedEvent.create({ requestId: REQUEST, code: "ACME-4F7K2" });
    observe("event", { name, data });
  },
  check: (_h, obs, expected) =>
    differs("event", "matches name", obs.find((o) => o.checkpoint === "event")?.value, expected) ??
    pass,
  calibrations: [
    {
      name: "wrong event name",
      law: "matches name",
      history: { enumerated: 1 },
      corrupt: (obs) =>
        obs.map((o) =>
          o.checkpoint === "event"
            ? {
                ...o,
                value: {
                  name: "membership-request/verification.started",
                  data: { requestId: REQUEST },
                },
              }
            : o,
        ),
    },
  ],
});
