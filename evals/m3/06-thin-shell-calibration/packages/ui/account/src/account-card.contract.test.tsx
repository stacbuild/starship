import { describe, expect, test } from "bun:test";
import type { AccountView } from "@acme/account-contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountCard } from "./account-card";

const ACCOUNT: AccountView = {
  id: "acc-1",
  name: "Ada Studio",
  status: "active",
  members: 0,
  balanceCents: 0,
  daysLeft: null,
};

const ignore = () => undefined;

const render = (overrides: Partial<AccountView>) =>
  renderToStaticMarkup(
    <AccountCard account={{ ...ACCOUNT, ...overrides }} onClose={ignore} onReopen={ignore} />,
  );

const card = (...content: ReadonlyArray<string>) =>
  `<section aria-label="Ada Studio"><h2>Ada Studio</h2>${content.join("")}</section>`;

describe("account card contract (LOCKED)", () => {
  test("an active account can close", () => {
    expect(render({})).toBe(
      card("<p>Only you</p>", '<button type="button">Close account</button>'),
    );
  });

  test("a balance or a member blocks the close button", () => {
    expect(render({ balanceCents: 1250 })).toBe(
      card(
        "<p>Only you</p>",
        "<p>Pay $12.50 before you close this account.</p>",
        '<button type="button" disabled="">Close account</button>',
      ),
    );
    expect(render({ members: 1 })).toBe(
      card("<p>1 member</p>", '<button type="button" disabled="">Close account</button>'),
    );
  });

  test("a closing account shows its days left and can stay open", () => {
    expect(render({ status: "closing", daysLeft: 14, members: 3 })).toBe(
      card(
        "<p>3 members</p>",
        '<p role="status">This account closes in 14 days.</p>',
        '<button type="button">Keep my account</button>',
      ),
    );
    expect(render({ status: "closing", daysLeft: 1 })).toContain("This account closes tomorrow.");
  });

  test("a suspended account shows no button", () => {
    expect(render({ status: "suspended", balanceCents: 500 })).toBe(
      card(
        "<p>Only you</p>",
        '<p role="alert">This account is suspended. Contact support to restore it.</p>',
      ),
    );
  });
});
