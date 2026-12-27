import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { accountColour } from "@/lib/accountColour";
import { useClockFormat } from "@/lib/clockFormat";
import { weeklyPaceMark } from "@/lib/coverage";
import { useDisplayMode } from "@/lib/displayMode";
import { canSwitchTo, isCompanyPlan, isPaused, moneyOf, planLimits, signInOf, type PlanLimit } from "@/lib/limits";
import { ago, ageSeconds, days, dayOrTime, dollars, duration, endsIn, refillTime, shownPct } from "@/lib/words";
import { displayName, isApiAccount, maskEmail, type Account } from "@/types";
import Avatar, { colourClass } from "../Avatar";
import Icon from "../Icon";
import Toggle from "../Toggle";
import Dialog from "../ui/Dialog";
import Spending from "./Spending";

const COLOURS = ["Blue", "Green", "Purple", "Pink", "Grey"];

interface AccountSheetProps {
  account: Account | null;
  accounts: Account[];
  now: number;
  countFable: boolean;
  locked: boolean;
  error: string | null;
  onClose: () => void;
  onSwitch: () => void;
  onSignIn: () => void;
  onSetEnabled: (enabled: boolean) => void;
  /** These three reject with a readable message. */
  onRename: (name: string | null) => Promise<void>;
  onColour: (colour: number) => Promise<void>;
  onRemove: () => Promise<void>;
  onMove: (direction: -1 | 1) => void;
  onHistory: () => void;
}

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Everything about one account, on the right edge. */
export default function AccountSheet(props: AccountSheetProps) {
  const { account, onClose } = props;
  return (
    <Dialog open={account !== null} onClose={onClose} label={account ? displayName(account) : "Account"} variant="drawer">
      {account && <Sheet {...props} account={account} key={account.number} />}
    </Dialog>
  );
}

function Limit({ title, limit, foot, tick }: { title: string; limit: PlanLimit; foot: ReactNode; tick?: number | null }) {
  const mode = useDisplayMode();
  const { used } = limit;
  const tone = used === null ? "" : used >= 90 ? "r" : used >= 75 ? "w" : "";
  return (
    <div className="lim">
      <p>
        <b>{title}</b>
        <span>{used === null ? "–" : `${shownPct(used, mode)}% ${mode}`}</span>
      </p>
      <div className={`track${used === null ? " none" : ""}`}>
        {used !== null && <i className={tone} style={{ width: `${shownPct(used, mode)}%` }} />}
        {tick != null && <u style={{ left: `${mode === "left" ? 100 - tick : tick}%` }} data-tip="Where you would be if you used it evenly" />}
      </div>
      <p className="s m">
        <span>{foot}</span>
      </p>
    </div>
  );
}

function Limits({ account, now }: { account: Account; now: number }) {
  const clock = useClockFormat();
  const limits = planLimits(account);
  if (limits.length === 0) return <p className="m">No usage data yet. The limits appear after the first check.</p>;

  const week = account.usage?.sevenDay;
  const mark = weeklyPaceMark(account.usage, now);
  const foot = (l: PlanLimit): string => {
    if (l.used === null) return "Claude sent no number for this one yet.";
    const when = refillTime(l.resetsAt, clock, now);
    const wait = l.resetsAt ? Date.parse(l.resetsAt) - now : 0;
    if (l.kind === "fiveHour") {
      if (l.used === 0 && !when) return "Not used yet. The 5 hours start when you use it.";
      return when ? `${when}${wait > 0 ? `, in ${duration(wait)}` : ""}.` : "";
    }
    const refill = when ? `${when}. ` : "";
    if (l.kind === "model") return `${refill}When it is empty, other models still work.`;
    if (week?.willLastToReset === false && week.projectedExhaustionAt) {
      return `${refill}At this pace it is empty ${dayOrTime(week.projectedExhaustionAt, clock, now) ?? "before then"}.`;
    }
    if (mark === null) return refill;
    const fast = week?.aheadOfPace ?? l.used > mark;
    return `${refill}${fast ? "Using it faster than the week allows." : "On a good pace for the week."}`;
  };
  const title = (l: PlanLimit) => (l.kind === "fiveHour" ? "5-hour limit" : l.kind === "week" ? "Weekly limit" : `${l.name}, weekly`);

  return (
    <>
      {limits.map((l) => (
        <Limit key={l.id} title={title(l)} limit={l} foot={foot(l)} tick={l.kind === "week" && l.used !== null ? mark : null} />
      ))}
      {!limits.some((l) => l.kind === "fiveHour") && <p className="s m">This plan has no 5-hour limit.</p>}
    </>
  );
}

function Sheet(props: AccountSheetProps & { account: Account }) {
  const { account, accounts, now, countFable, locked } = props;
  const name = displayName(account);
  const clock = useClockFormat();
  const [draft, setDraft] = useState(account.alias ?? "");
  const [removing, setRemoving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const cancelled = useRef(false);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => setDraft(account.alias ?? ""), [account.alias]);
  useEffect(() => {
    if (removing) keep.current?.focus();
  }, [removing]);

  const api = isApiAccount(account);
  const company = isCompanyPlan(account);
  const money = moneyOf(account);
  const signIn = signInOf(account, now);
  const paused = isPaused(account);
  const place = accounts.findIndex((a) => a.number === account.number);
  const age = ageSeconds(account.usageFetchedAt, now) ?? account.usageAgeSeconds ?? null;

  const edit = (action: Promise<void>, fallback: string) => {
    setEditError(null);
    action.catch((e: unknown) => setEditError(message(e, fallback)));
  };
  const commitName = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    const next = draft.trim();
    if (next !== (account.alias ?? "")) edit(props.onRename(next || null), "Couldn't rename this account.");
  };
  const onNameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") e.currentTarget.blur();
    if (e.key === "Escape") {
      // Puts the old name back; the panel itself stays open.
      e.preventDefault();
      e.stopPropagation();
      cancelled.current = true;
      setDraft(account.alias ?? "");
      e.currentTarget.blur();
    }
  };
  const colour = accountColour(account);
  const pickColour = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const to = (index + step + COLOURS.length) % COLOURS.length;
    (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
    edit(props.onColour(to + 1), "Couldn't change the colour.");
  };

  // A token without an email gets a made-up one, so there is nothing to match a sign-in to.
  const named = !account.email.endsWith("@token.local");
  const signInText =
    signIn.kind === "good"
      ? `Good for ${days(signIn.days)} more`
      : signIn.kind === "ending"
        ? `It ${endsIn(signIn.days)}. Signing in again takes a minute.`
        : account.token
          ? named
            ? "Added from a token, which can't be renewed."
            : "Added from a token, which can't be renewed. To use a normal sign-in, add the account again and remove this one."
          : null;

  return (
    <div className={colourClass(account)}>
      <div className="sheet-head">
        <Avatar account={account} />
        <div>
          <h2>{name}</h2>
          <span className="s">
            {[account.alias?.trim() ? maskEmail(account.email) : null, account.isOrganization ? account.organizationName : null, api ? "API key" : null].filter(Boolean).join(", ")}
          </span>
        </div>
        <button type="button" className="ib" aria-label="Close" onClick={props.onClose}>
          <Icon name="x" />
        </button>
      </div>

      <div className="sheet-body">
        {signIn.kind === "ended" && (
          <div>
            <h2>This sign-in has ended</h2>
            <p className="m" style={{ margin: "4px 0 12px" }}>
              Nothing is lost. Sign in again and it carries on.
            </p>
            <button type="button" className="btn p" disabled={locked} onClick={props.onSignIn}>
              Sign in
            </button>
          </div>
        )}
        {signIn.kind === "mismatch" && (
          <div>
            <h2>Claude Code is signed in as someone else</h2>
            <p className="m" style={{ marginTop: 4 }}>
              The sign-in Claude Code uses now belongs to a different account. Switch to the account you want and it is put right.
            </p>
          </div>
        )}
        {props.error && (
          <p className="note" role="alert">
            {props.error}
          </p>
        )}

        {api || company ? <Spending account={account} now={now} locked={locked} /> : signIn.kind !== "ended" && <Limits account={account} now={now} />}
        {!api && !company && money && (
          <div>
            <b>Paid credits</b>
            <p className="s m">
              {dollars(money.spent, money.currency)} spent
              {money.of !== null ? ` of ${dollars(money.of, money.currency)}` : " this month, no limit"}. They are only used when the plan is empty.
              {refillTime(money.resetsAt, clock, now) ? ` Starts again ${refillTime(money.resetsAt, clock, now)}.` : ""}
            </p>
          </div>
        )}
        <div className="row s m">
          <span>{age === null ? "Not checked yet" : `Updated ${ago(age).toLowerCase()}`}</span>
          <span className="sp" />
          <button type="button" className="link" onClick={props.onHistory}>
            See its usage
          </button>
        </div>

        <div>
          {!api && signInText && (
            <div className="st">
              <div>
                <b>Sign-in</b>
                <p>{signInText}</p>
              </div>
              {(!account.token || named) && (
                <button type="button" className={`btn${signIn.kind === "ending" ? " p" : ""}`} disabled={locked} onClick={props.onSignIn}>
                  {account.token ? "Sign in instead" : "Sign in again"}
                </button>
              )}
            </div>
          )}
          <div className="st">
            <div>
              <b>Let auto-switch use this account</b>
              <p>
                {account.active
                  ? "The account in use is always available."
                  : paused
                    ? "Paused. Auto-switch skips it."
                    : signIn.kind === "ended"
                      ? "Auto-switch skips it until you sign in again."
                    : api
                      ? "Used only when the others are empty."
                      : "Auto-switch can use it."}
              </p>
            </div>
            <Toggle
              checked={!paused}
              ariaLabel="Let auto-switch use this account"
              disabled={locked || (account.active && !paused)}
              onChange={props.onSetEnabled}
            />
          </div>
        </div>

        <div>
          <div className="field">
            <label htmlFor="account-name">Name and colour</label>
            <input
              id="account-name"
              type="text"
              maxLength={40}
              autoComplete="off"
              value={draft}
              placeholder={maskEmail(account.email)}
              disabled={locked}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitName}
              onKeyDown={onNameKey}
            />
          </div>
          <div className="sw5" role="radiogroup" aria-label="Colour" style={{ marginTop: 12 }}>
            {COLOURS.map((label, i) => (
              <button
                key={label}
                type="button"
                role="radio"
                className={`k${i + 1}`}
                aria-checked={colour === i + 1}
                aria-label={label}
                title={label}
                tabIndex={colour === i + 1 ? 0 : -1}
                aria-disabled={locked || undefined}
                onKeyDown={(e) => !locked && pickColour(e, i)}
                onClick={() => !locked && edit(props.onColour(i + 1), "Couldn't change the colour.")}
              />
            ))}
          </div>
          {editError && (
            <p className="err" role="alert" style={{ marginTop: 10 }}>
              {editError}
            </p>
          )}
        </div>

        {accounts.length > 1 && (
          <div className="row">
            <div>
              <b>Place in your list</b>
              <p className="s m" aria-live="polite">
                Number {place + 1} of {accounts.length}
              </p>
            </div>
            <span className="sp" />
            <button type="button" className="btn" disabled={locked || place <= 0} onClick={() => props.onMove(-1)}>
              Move up
            </button>
            <button type="button" className="btn" disabled={locked || place === accounts.length - 1} onClick={() => props.onMove(1)}>
              Move down
            </button>
          </div>
        )}

        {removing ? (
          <div>
            <b>Remove {name}?</b>
            <p className="s m" style={{ margin: "3px 0 12px" }}>
              CC Logins forgets this sign-in. The Claude account itself is not touched, and you can add it again later.
            </p>
            <div className="row">
              <button type="button" className="btn" ref={keep} onClick={() => setRemoving(false)}>
                Keep it
              </button>
              <button type="button" className="btn bad" disabled={locked} onClick={() => edit(props.onRemove(), "Couldn't remove this account.")}>
                Remove for good
              </button>
            </div>
          </div>
        ) : (
          <div className="row wrap">
            {!account.active && signIn.kind !== "ended" && (
              <button type="button" className="btn p" disabled={locked || !canSwitchTo(account, countFable)} onClick={props.onSwitch}>
                <span className="cut">Switch to {name}</span>
              </button>
            )}
            <span className="sp" />
            {account.active ? (
              <span className="s m">Switch to another account before removing it.</span>
            ) : (
              <button type="button" className="btn q bad" disabled={locked} onClick={() => setRemoving(true)}>
                Remove
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
