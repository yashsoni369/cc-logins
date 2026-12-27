/** One of the other accounts. The row is its own meter; pressing it opens its limits and the pause button. */

import { Fragment } from "react";

import Avatar from "@/components/notch/Avatar";
import type { NotchActions } from "@/components/notch/useNotchActions";
import type { NotchData } from "@/components/notch/useNotchData";
import WeekPace from "@/components/notch/WeekPace";
import { accountColour } from "@/lib/accountColour";
import {
  accountFace,
  ageText,
  bigText,
  DASH,
  describe,
  isMismatched,
  isPaused,
  isSignedOut,
  isStale,
  moneyText,
  refillText,
  shown,
  signInEndText,
  toneFor,
  type Face,
} from "@/lib/notchFace";
import { refillTime } from "@/lib/words";
import { displayName, shortName, type Account } from "@/types";

interface RowState {
  sub: string;
  /** A second line: why it is skipped, or how old the numbers are. */
  note?: string | null;
  pill: { text: string; tone: "" | " w" | " r" } | null;
  /** The sign-in needs the user before anything else. */
  sign: "Sign in" | "Renew" | null;
}

function moneySub(face: Face): string | null {
  if (face.by?.kind !== "money") return null;
  const { of, amount, currency, source, prepaid, estimated } = face.by.money;
  if (of === null) return source === "credits" ? "Credits spent, plan is empty" : `Spent${estimated ? ", estimated" : ", no limit"}`;
  if (amount <= 0) return "No credit left";
  if (source === "credits") return `Credits left, plan is empty`;
  return `Left of ${moneyText(of, currency)}${prepaid ? " prepaid" : ""}`;
}

function rowState(account: Account, face: Face, isNext: boolean, data: NotchData, now: number): RowState {
  if (isSignedOut(account)) return { sub: "Its sign-in ended", pill: { text: "Signed out", tone: " r" }, sign: "Sign in" };
  if (isMismatched(account)) {
    return { sub: "Signed in as someone else", pill: { text: "Wrong sign-in", tone: " r" }, sign: null };
  }
  const main = face.by?.kind === "limit" ? face.by.limit : null;
  const refill = main ? refillText(main.window, data.clock, now) : null;
  const empty = face.left !== null && face.left <= 0;
  const limitSub = !main
    ? account.checksRefused
      ? "Claude is limiting checks"
      : "No usage data yet"
    : [main.label, refill].filter(Boolean).join(", ");
  const age = isStale(account) ? ageText(account) : null;
  const ending = signInEndText(account, now);
  const sub = moneySub(face) ?? limitSub;
  const note = ending ?? (isPaused(account) ? "Auto-switch skips it" : age ? `Updated ${age} ago` : null);
  const tone = toneFor(face.left);
  const pill: RowState["pill"] = ending
    ? { text: "Renew", tone: " w" }
    : isPaused(account)
      ? { text: "Paused", tone: "" }
      : isNext && !empty
        ? { text: "Next", tone: "" }
        : tone !== "ok"
          ? { text: empty ? "Empty" : "Low", tone: " w" }
          : null;
  return { sub, note, pill, sign: ending ? "Renew" : null };
}

export interface AccountRowProps {
  account: Account;
  data: NotchData;
  actions: NotchActions;
  now: number;
  open: boolean;
  /** A stopped switch blocks every change until the restart. */
  blocked: boolean;
  onToggle: () => void;
  onOpenMain: () => void;
}

export default function AccountRow({ account, data, actions, now, open, blocked, onToggle, onOpenMain }: AccountRowProps) {
  const face = accountFace(account, data.countFable);
  const name = displayName(account);
  const isNext = data.next?.number === account.number;
  const { sub, note, pill, sign } = rowState(account, face, isNext, data, now);
  const money = face.by?.kind === "money" ? face.by.money : null;
  const signedOut = isSignedOut(account) || isMismatched(account);
  const paused = isPaused(account);
  const busy = actions.pending === account.number;
  const fill = signedOut || face.left === null ? 0 : face.by?.kind === "money" ? face.left : shown(face.left, data.mode);
  const detailId = `nrow-${account.number}`;
  const short = shortName(account);

  return (
    <div className={`nacc k${accountColour(account)}${paused ? " off" : ""}${isStale(account) || data.outdated ? " is-stale" : ""}`} role="listitem">
      {fill > 0 && <i className="nfill" style={{ width: `${fill}%` }} />}
      <div className="nacc-main">
        <button
          type="button"
          className="ngo"
          aria-expanded={open}
          aria-controls={open ? detailId : undefined}
          aria-label={`${describe(account, face, data.mode)}${isNext ? ", next" : ""}. ${sub}`}
          onClick={onToggle}
        >
          <Avatar account={account} small />
          <span className="cut grow">
            <span className="nname">
              <span className="cut" title={name}>{short}<span hidden>{name.slice(short.length)}</span></span>
              {pill && <span className={`npill${pill.tone}`}>{pill.text}</span>}
            </span>
            <span className="sub cut" title={sub}>{sub}</span>
            {note && <span className="sub cut" title={note}>{note}</span>}
          </span>
          <span className="npct">{signedOut ? "" : money ? moneyText(money.amount, money.currency) : bigText(face, data.mode)}</span>
        </button>
        {sign ? (
          <button type="button" className="nbtn p" aria-label={`${sign}: ${name}`} onClick={onOpenMain}>
            {sign}
          </button>
        ) : (
          <button
            type="button"
            className={`nbtn${isNext && !(face.left !== null && face.left <= 0) ? " p" : ""}`}
            aria-label={`Switch to ${name}`}
            disabled={blocked || account.linked || actions.pending !== null}
            onClick={() => actions.switchTo(account.number)}
          >
            {busy ? "Wait" : "Switch"}
          </button>
        )}
      </div>
      {open && (
        <div className="nmore" id={detailId}>
          {face.limits.map((limit) => (
            <Fragment key={`${limit.key}:${limit.label}`}>
              <p>
                <span>{limit.label}</span>
                <b>{limit.left === null ? DASH : `${shown(limit.left, data.mode)}% ${data.mode}`}</b>
                <span className="grow">{limit.left === null ? "No usage data yet" : refillText(limit.window, data.clock, now)}</span>
              </p>
              {limit.key === "sevenDay" && !signedOut && <WeekPace account={account} face={face} mode={data.mode} now={now} />}
            </Fragment>
          ))}
          {money && (
            <p>
              <span>{money.of === null ? "Spent" : "Left"}</span>
              <b>{moneyText(money.amount, money.currency)}</b>
              <span className="grow">{money.of === null ? "No limit set" : `of ${moneyText(money.of, money.currency)}`}
                {refillTime(money.resetsAt, data.clock, now) ? `, until ${refillTime(money.resetsAt, data.clock, now)}` : ""}</span>
            </p>
          )}
          <div className="nrow">
            <button
              type="button"
              className="nbtn"
              disabled={blocked || actions.pending !== null}
              title={paused ? "Let auto-switch use this one again" : "Make auto-switch skip this one"}
              onClick={() => actions.setPaused(account.number, !paused)}
            >
              {paused ? "Resume" : "Pause"}
            </button>
            <button type="button" className="nbtn" onClick={onOpenMain}>
              Open in CC Logins
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
