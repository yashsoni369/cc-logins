import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode, type DisplayMode } from "@/lib/displayMode";
import { canSwitchTo, isCompanyPlan, isPaused, leftPct, planLimits, readingOf, signInOf, type Reading, type SignIn } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { dollars, endsIn, refillTime, shownPct } from "@/lib/words";
import { displayName, isApiAccount, type Account } from "@/types";
import Avatar, { colourClass } from "../Avatar";

/** At or under this much left, an account is marked as low. */
const LOW = 25;

function subline(account: Account, reading: Reading, signIn: SignIn, now: number, clock: ClockFormat): string {
  if (signIn.kind === "ended") return "Its sign-in ended";
  if (signIn.kind === "mismatch") return "Claude Code is signed in as someone else";
  if (signIn.kind === "ending") return `Sign-in ${endsIn(signIn.days)}`;
  if (isPaused(account)) return "Skipped when switching for you";
  if (reading.kind === "none") return "No reading yet";
  if (reading.kind === "credits") {
    const { money } = reading;
    return money.left === null ? "Plan empty, paying as you go" : `Plan empty, ${dollars(money.left, money.currency)} of credits left`;
  }
  if (reading.kind === "money") {
    const { money } = reading;
    if (money.left === null) return isCompanyPlan(account) ? "Spent this month, no limit" : "Spent so far, no limit set";
    if (money.left <= 0) return "No credit left";
    if (isApiAccount(account)) return "Used only when the others are empty";
    return `Left of ${dollars(money.of ?? 0, money.currency)}, company plan`;
  }
  const { limit } = reading;
  const refill = refillTime(limit.resetsAt, clock, now);
  if (limit.used >= 100) return refill ? `Refills ${refill}` : "Waiting for its refill";
  if (limit.used === 0) return "Full";
  if (limit.kind === "fiveHour") return refill ? `Refills ${refill}` : "5-hour limit";
  const name = limit.kind === "week" ? "This week" : limit.name;
  return refill ? `${name}, refills ${refill}` : name;
}

/** The limits the big number is not about: "5-hour 2%, refills 3:50 PM". */
function otherLimits(account: Account, reading: Reading, mode: DisplayMode, now: number, clock: ClockFormat): string[] {
  const main = reading.kind === "plan" || reading.kind === "credits" ? reading.limit.id : null;
  return planLimits(account)
    .filter((l) => l.id !== main)
    .map((l) => {
      const refill = refillTime(l.resetsAt, clock, now);
      return `${l.name} ${l.used === null ? "–" : `${shownPct(l.used, mode)}%`}${refill ? `, refills ${refill}` : ""}`;
    });
}

function Tag({ account, reading, signIn, next }: { account: Account; reading: Reading; signIn: SignIn; next: boolean }) {
  if (signIn.kind === "ended") return <span className="pill r">Signed out</span>;
  if (signIn.kind === "mismatch") return <span className="pill w">Check</span>;
  if (signIn.kind === "ending") return <span className="pill w">Renew</span>;
  if (isPaused(account)) return <span className="pill">Paused</span>;
  if (next) return <span className="pill">Next</span>;
  const left = leftPct(reading);
  if (left !== null && left <= 0) return <span className="pill w">Empty</span>;
  if (left !== null && left <= LOW) return <span className="pill w">Low</span>;
  return null;
}

/** Another account. The row is its own meter: the tint fills as far as it has left. */
export default function AccountRow({
  account,
  next,
  countFable,
  now,
  locked,
  busy,
  error,
  onOpen,
  onSwitch,
  onSignIn,
}: {
  account: Account;
  next: boolean;
  countFable: boolean;
  now: number;
  /** Another change is under way: they all share one lock. */
  locked: boolean;
  busy: "switching" | "signIn" | null;
  error: string | null;
  onOpen: () => void;
  onSwitch: () => void;
  onSignIn: () => void;
}) {
  const mode = useDisplayMode();
  const clock = useClockFormat();
  const reading = readingOf(account, countFable);
  const signIn = signInOf(account, now);
  const name = displayName(account);
  const ended = signIn.kind === "ended";

  const others = ended ? [] : otherLimits(account, reading, mode, now, clock);

  let amount = "–";
  let fill = 0;
  if (reading.kind === "plan" || reading.kind === "credits") {
    fill = shownPct(reading.limit.used, mode);
    amount = `${fill}%`;
  } else if (reading.kind === "money") {
    const { money } = reading;
    fill = money.leftPct ?? 0;
    amount = dollars(Math.floor(money.left ?? money.spent), money.currency);
  }

  return (
    <div className={`ac ${colourClass(account)}${isPaused(account) ? " off" : ""}`} style={{ viewTransitionName: `acc-${account.number}` }}>
      {!ended && fill > 0 && <i style={{ width: `${fill}%` }} />}
      <button type="button" className="go" onClick={onOpen}>
        <Avatar account={account} />
        <span className="who">
          <span className="nm">
            <span>{name}</span> <Tag account={account} reading={reading} signIn={signIn} next={next} />
          </span>
          <span className="sub">{subline(account, reading, signIn, now, clock)}</span>
          {others.map((text) => <span className="sub" key={text}>{text}</span>)}
        </span>
        {!ended && (
          <span className="pc">
            {amount}
            <span className="sr"> {reading.kind === "plan" || reading.kind === "credits" ? mode : ""}, details</span>
          </span>
        )}
      </button>
      {ended || signIn.kind === "ending" ? (
        <button type="button" className="btn p" disabled={locked} onClick={onSignIn} aria-label={`${ended ? "Sign in to" : "Renew sign-in for"} ${name}`}>
          {busy === "signIn" ? "Waiting…" : ended ? "Sign in" : "Renew"}
        </button>
      ) : (
        <button
          type="button"
          className={`btn${next ? " p" : ""}`}
          disabled={locked || !canSwitchTo(account, countFable)}
          onClick={onSwitch}
          aria-label={`Switch to ${name}`}
        >
          {busy === "switching" ? "Switching…" : "Switch"}
        </button>
      )}
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
