import Icon from "@/components/notch/Icon";
import { displayName, isApiAccount, type Account } from "@/types";

/** The account's coloured square: its first letter, or a key for an API key. */
export default function Avatar({ account, small = false }: { account: Account; small?: boolean }) {
  return (
    <span className={`nface${small ? " sm" : ""}`} aria-hidden="true">
      {isApiAccount(account) ? <Icon name="key" /> : (Array.from(displayName(account))[0] ?? "?").toUpperCase()}
    </span>
  );
}
