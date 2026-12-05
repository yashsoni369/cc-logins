import { bindingUtilisation, quotaState, type Account } from "@/types";

export interface NotchSlots {
  /** The accounts that get a ring, in account-number order. */
  visible: Account[];
  /** How many accounts did not fit: the "+N" ring. */
  overflow: number;
}

/**
 * Lower ranks are kept first. The active account always stays; then the
 * accounts closest to a limit (red, then amber) so a collapsed notch never
 * hides the one that is about to matter; then the rest. Accounts held out of
 * rotation come last and go first. Ties go to the lower account number.
 */
function rank(account: Account, activeNumber: number | null): number {
  if (account.number === activeNumber) return 0;
  if (account.usageStatus === "disabled") return 4;
  const state = quotaState(bindingUtilisation(account.usage));
  if (state === "danger") return 1;
  if (state === "caution") return 2;
  return 3;
}

/**
 * Rows the collapsed notch has room for. (`DEFAULT_CONTENT_HEIGHT` in notch.rs,
 * 14 px grip + 5 x 38 px = 204 px, is only the height the window starts with,
 * before the page has measured itself; five rows render about 246 px tall.)
 */
export const NOTCH_ROWS = 5;

/**
 * Which accounts get a ring when the notch has `rows` rows to give, the "+N"
 * row and the recovery alert included. All of them when they fit; when they
 * do not, one row less for rings so the last row can be "+N", and the notch
 * never grows past `rows`. Up to five accounts are five rings with no "+N".
 * Which accounts are kept is [`slotAccounts`]'s rule.
 */
export function ringSlots(
  accounts: readonly Account[],
  activeNumber: number | null,
  rows: number = NOTCH_ROWS,
): NotchSlots {
  const room = Math.max(0, Math.floor(rows));
  return slotAccounts(accounts, activeNumber, accounts.length <= room ? room : Math.max(0, room - 1));
}

/**
 * Choose which accounts get a ring in the collapsed notch.
 *
 * With more accounts than `slots`, the active, red (>= 90 %) and amber
 * (75-89 %) accounts are kept first, then the others by account number, and
 * held-out accounts are dropped before any of those. If red accounts alone
 * outnumber the slots, the active one and the lowest-numbered reds are kept.
 * Unknown usage counts as neither red nor amber, as everywhere else.
 */
export function slotAccounts(
  accounts: readonly Account[],
  activeNumber: number | null,
  slots: number,
): NotchSlots {
  const capacity = Math.max(0, Math.floor(slots));
  const kept = accounts
    .map((account) => ({ account, rank: rank(account, activeNumber) }))
    .sort((a, b) => a.rank - b.rank || a.account.number - b.account.number)
    .slice(0, capacity)
    .map(({ account }) => account)
    .sort((a, b) => a.number - b.number);
  return { visible: kept, overflow: accounts.length - kept.length };
}
