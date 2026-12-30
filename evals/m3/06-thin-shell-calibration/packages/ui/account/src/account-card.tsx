import type { AccountView } from "@acme/account-contracts";
import { closingNotice, memberCount } from "./account-copy";

type AccountCardProps = {
  readonly account: AccountView;
  readonly onClose: () => void;
  readonly onReopen: () => void;
};

export function AccountCard({ account, onClose, onReopen }: AccountCardProps) {
  return (
    <section aria-label={account.name}>
      <h2>{account.name}</h2>
      {account.members > 0 ? <p>{memberCount(account.members)}</p> : <p>Only you</p>}
      {account.status === "closing" && account.daysLeft !== null ? (
        <p role="status">{closingNotice(account.daysLeft)}</p>
      ) : null}
      {account.status === "suspended" ? (
        <p role="alert">This account is suspended. Contact support to restore it.</p>
      ) : null}
      {account.status === "active" && account.balanceCents > 0 ? (
        <p>Pay ${(account.balanceCents / 100).toFixed(2)} before you close this account.</p>
      ) : null}
      {account.status === "closing" && account.daysLeft !== null ? (
        <button type="button" onClick={onReopen}>
          Keep my account
        </button>
      ) : null}
      {account.status === "active" ? (
        <button
          type="button"
          onClick={onClose}
          disabled={account.balanceCents > 0 || account.members > 0}
        >
          Close account
        </button>
      ) : null}
    </section>
  );
}
