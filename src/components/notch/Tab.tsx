/** The notch at rest, 58 px wide: the account in use as rings, the others as small meters. */

import Rings from "@/components/notch/Rings";
import WaterLoader from "@/components/WaterLoader";
import { accountColour } from "@/lib/accountColour";
import {
  accountFace,
  ageText,
  DASH,
  describe,
  isMismatched,
  isPaused,
  isSignedOut,
  isStale,
  shown,
  tabText,
  toneFor,
  type DisplayMode,
  type Face,
} from "@/lib/notchFace";
import { METER_ROOM, slotAccounts } from "@/lib/notchSlots";
import type { Account } from "@/types";

const NO_READING: Face = { limits: [], money: null, by: null, left: null };

export interface TabProps {
  accounts: Account[];
  active: Account | null;
  mode: DisplayMode;
  countFable: boolean;
  secondsLeft: number | null;
  needsRepair: boolean;
  state: "loading" | "empty" | "failed" | "ready";
  /** Claude Code uses an account that isn't in the list. */
  unlisted?: boolean;
  onExpand: () => void;
  onOpenAdd: () => void;
}

function Meter({ account, mode, countFable }: { account: Account; mode: DisplayMode; countFable: boolean }) {
  const face = accountFace(account, countFable);
  const broken = isSignedOut(account) || isMismatched(account);
  const fill = face.left === null ? null : face.by?.kind === "money" ? face.left : shown(face.left, mode);
  const kind = broken ? " x" : fill === null ? " none" : "";
  return (
    <span className={`nmeter k${accountColour(account)}${kind}${isPaused(account) ? " off" : ""}`}>
      {!broken && fill !== null && <i style={{ height: `${Math.max(fill, 6)}%` }} />}
    </span>
  );
}

export default function Tab({ accounts, active, mode, countFable, secondsLeft, needsRepair, state, unlisted, onExpand, onOpenAdd }: TabProps) {
  if (state === "empty") {
    return (
      <button type="button" className="ntab k1" aria-label="CC Logins. No accounts yet. Open the app to add one." onClick={onOpenAdd}>
        <Rings face={NO_READING} mode={mode} />
        <b>+</b>
        <small>add</small>
      </button>
    );
  }
  if (state !== "ready" || !active) {
    const words = state === "loading" ? "Loading" : state === "failed" ? "Can't load your accounts" : unlisted ? "Claude Code uses an account that isn't in your list" : "No account is in use";
    return (
      <button type="button" className="ntab k1" aria-label={`CC Logins. ${words}. Open`} title={words} onClick={onExpand}>
        {state === "loading" && <span role="status" className="sr-only">Loading</span>}
        {state === "loading" ? <WaterLoader size={48} /> : <Rings face={NO_READING} mode={mode} />}
        {state !== "loading" && <b>{state === "failed" ? "!" : DASH}</b>}
        <small>{state === "loading" ? "loading" : state === "failed" ? "retry" : "none"}</small>
      </button>
    );
  }

  const face = accountFace(active, countFable);
  const text = tabText(face, mode);
  const signedOut = isSignedOut(active) || isMismatched(active);
  const trouble = needsRepair || signedOut;
  const others = accounts.filter((account) => account.number !== active.number);
  // The last two meters' room goes to "+N" when not all of them fit.
  const { visible, overflow } = slotAccounts(others, null, others.length <= METER_ROOM ? METER_ROOM : METER_ROOM - 2);
  const urgent = others.filter((account) => toneFor(accountFace(account, countFable).left) !== "ok" && !isPaused(account));
  const age = isStale(active) ? ageText(active) : null;

  const label = [
    "CC Logins",
    needsRepair ? "Needs a restart" : "",
    describe(active, face, mode),
    secondsLeft !== null ? `Switching in ${secondsLeft} seconds` : "",
    urgent.length ? `Running low: ${urgent.map((account) => describe(account, accountFace(account, countFable), mode)).join("; ")}` : "",
    "Open",
  ]
    .filter(Boolean)
    .join(". ");

  return (
    <button
      type="button"
      className={`ntab k${accountColour(active)}${isStale(active) ? " is-stale" : ""}`}
      aria-label={label}
      onClick={onExpand}
    >
      <Rings face={signedOut ? NO_READING : face} mode={mode} />
      {trouble ? <b className="bad">!</b> : <b className={text.number.length > 4 ? "long" : undefined}>{text.number}</b>}
      {secondsLeft !== null ? (
        <small className="warn">in {secondsLeft}s</small>
      ) : trouble ? (
        <small className="bad">{needsRepair ? "restart" : "sign in"}</small>
      ) : (
        <small>{text.label}</small>
      )}
      {age && <small className="old">{age} old</small>}
      {visible.length > 0 && (
        <span className="nmeters" aria-hidden="true">
          {visible.map((account) => (
            <Meter key={account.number} account={account} mode={mode} countFable={countFable} />
          ))}
          {overflow > 0 && <small>+{overflow}</small>}
        </span>
      )}
    </button>
  );
}
