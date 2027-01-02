/** One account in the widget and the tray panel, as a plain row: its name, its limits in lines, and a switch button. */

import LimitBars from "@/components/notch/LimitBars";
import type { NotchActions } from "@/components/notch/useNotchActions";
import type { NotchData } from "@/components/notch/useNotchData";
import { accountColour } from "@/lib/accountColour";
import { planLimits } from "@/lib/limits";
import { accountFace, ageText, describe, isMismatched, isPaused, isSignedOut, isStale, moneyText, signInEndText, type Face } from "@/lib/notchFace";
import { resetsText } from "@/lib/words";
import { displayName, shortName, type Account } from "@/types";

/** Dollars in words, or why there is nothing to show. Null when the limits say it all. */
function dollarLine(account: Account, face: Face, data: NotchData, now: number): string | null {
  const { money } = face;
  if (!money) return face.limits.length ? null : account.checksRefused ? "Claude is limiting checks" : "No usage data yet";
  const amount = moneyText(money.amount, money.currency);
  if (money.source === "credits") {
    if (face.by?.kind !== "money") return null;
    return money.of === null ? `${amount} of credits spent, the plan is used up` : `${amount} of credits left, the plan is used up`;
  }
  if (money.of === null) return `${amount} spent this month${money.estimated ? ", estimated" : ", no limit"}`;
  if (money.amount <= 0) return "No credit left";
  const again = money.prepaid ? null : resetsText(money.resetsAt, data.clock, now);
  return `${amount} left of ${moneyText(money.of, money.currency)}${money.prepaid ? " prepaid" : ""}${again ? ` ${again.replace("resets", "until")}` : ""}`;
}

export interface AccountRowProps {
  account: Account;
  data: NotchData;
  actions: NotchActions;
  now: number;
  /** A stopped switch blocks every change until the restart. */
  blocked: boolean;
  onOpenMain: () => void;
}

export default function AccountRow({ account, data, actions, now, blocked, onOpenMain }: AccountRowProps) {
  const face = accountFace(account, data.countFable);
  const name = displayName(account);
  const short = shortName(account);
  const isNext = data.next?.number === account.number && !(face.left !== null && face.left <= 0);
  const signedOut = isSignedOut(account);
  const mismatched = isMismatched(account);
  const paused = isPaused(account);
  const ending = signInEndText(account, now);
  const age = isStale(account) ? ageText(account) : null;
  const old = isStale(account) || (account.active && data.outdated);
  const pill = signedOut
    ? { text: "Signed out", tone: " r" }
    : mismatched
      ? { text: "Wrong sign-in", tone: " r" }
      : ending
        ? { text: "Renew", tone: " w" }
        : paused
          ? { text: "Paused", tone: "" }
          : isNext && !account.active
            ? { text: "Next", tone: "" }
            : null;
  const note = signedOut
    ? "Its sign-in ended"
    : mismatched
      ? "Signed in as someone else"
      : (ending ?? (paused ? "Auto-switch skips it" : age ? `Updated ${age} ago` : null));
  const dollars = signedOut || mismatched ? null : dollarLine(account, face, data, now);
  const sign = signedOut ? "Sign in" : ending ? "Renew" : null;

  return (
    <div className={`nacc k${accountColour(account)}${paused ? " off" : ""}`} role="listitem">
      <i className={`npoint${account.active ? " on" : ""}`} aria-hidden="true" />
      <button
        type="button"
        className="ngo"
        title={`${name}, open in CC Logins`}
        aria-label={`${describe(account, face, data.mode)}${isNext && !account.active ? ", next" : ""}. Open in CC Logins`}
        onClick={onOpenMain}
      >
        <span className="nname">
          <span className="cut" title={name}>{short}<span hidden>{name.slice(short.length)}</span></span>
          {pill && <span className={`npill${pill.tone}`}>{pill.text}</span>}
        </span>
        {note && <span className="sub cut">{note}</span>}
        {planLimits(account).length > 0 && (!signedOut || face.by !== null) && (
          <LimitBars account={account} mode={data.mode} clock={data.clock} now={now} old={old || signedOut || mismatched} />
        )}
        {dollars && <span className="sub">{dollars}</span>}
      </button>
      {sign ? (
        <button type="button" className="nbtn p" aria-label={`${sign}: ${name}`} onClick={onOpenMain}>
          {sign}
        </button>
      ) : account.active ? (
        <span className="nuse">In use</span>
      ) : (
        <button
          type="button"
          className={`nbtn${isNext ? " p" : ""}`}
          aria-label={`Switch to ${name}`}
          disabled={blocked || account.linked || actions.pending !== null}
          onClick={() => actions.switchTo(account.number)}
        >
          {actions.pending === account.number ? "Wait" : "Switch"}
        </button>
      )}
    </div>
  );
}
