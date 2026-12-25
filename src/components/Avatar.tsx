import { accountColour } from "@/lib/accountColour";
import { displayName, isApiAccount, type Account } from "@/types";
import Icon from "./Icon";

/** The account's colour class, which sets `--a` for everything inside it. */
export const colourClass = (account: Account) => `k${accountColour(account)}`;

export default function Avatar({ account, small = false }: { account: Account; small?: boolean }) {
  const initial = [...displayName(account)][0]?.toUpperCase() ?? "?";
  return (
    <span className={`av ${colourClass(account)}${small ? " av-sm" : ""}`} aria-hidden="true">
      {isApiAccount(account) ? <Icon name="key" /> : initial}
    </span>
  );
}
