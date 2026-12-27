import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode, type DisplayMode } from "@/lib/displayMode";
import { canSwitchTo, isCompanyPlan, isPaused, leftPct, planLimits, readingOf, signInOf, type Reading, type SignIn } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { dollars, endsIn, refillTime, shownPct } from "@/lib/words";
import { displayName, isApiAccount, type Account } from "@/types";
import Avatar, { colourClass } from "../Avatar";

/** At or under this much left, an account is marked as low. */
const LOW = 25;

/** Anything about the account that matters more than its numbers. */
function statusLine(account: Account, signIn: SignIn): string | null {
  if (signIn.kind === "ended") return "Its sign-in ended";
  if (signIn.kind === "mismatch") return "Signed in as someone else";
  if (signIn.kind === "ending") return `Sign-in ${endsIn(signIn.days)}`;
  if (account.linked) return "Kept for its linked folders";
  return isPaused(account) ? "Auto-switch skips this one" : null;
}

/** What the big number is about, and when that resets. */
function subline(account: Account, reading: Reading, now: number, clock: ClockFormat): string {
  if (reading.kind === "none") return account.checksRefused ? "Claude is limiting checks, trying again" : "No usage data yet";
  if (reading.kind === "credits") {
    const { money } = reading;
    return money.left === null ? "Plan empty, paying as you go" : `Plan empty, ${dollars(money.left, money.currency)} of credits left`;
  }
  if (reading.kind === "money") {
    const { money } = reading;
    if (money.left === null) return isCompanyPlan(account) ? "Spent this month, no limit" : "Spent so far, no limit set";
    if (money.left <= 0) return "No credit left";
    if (isApiAccount(account)) return "Used when the others are empty";
    return `Left of ${dollars(money.of ?? 0, money.currency)}, company plan`;
  }
  const { limit } = reading;
  const refill = refillTime(limit.resetsAt, clock, now);
  if (!refill && limit.used === 0) return "Not used yet";
  const name = limit.kind === "fiveHour" ? "5-hour limit" : limit.kind === "week" ? "This week" : limit.name;
  return refill ? `${name}, ${refill}` : name;
}

/** The limits the big number is not about, with their reset times: "5-hour 2%, 3:50 PM". */
function otherLimits(account: Account, reading: Reading, mode: DisplayMode, now: number, clock: ClockFormat): string[] {
  if (reading.kind === "none") return [];
  const main = reading.kind === "plan" ? reading.limit.id : null;
  const money = reading.kind === "money" ? refillTime(reading.money.resetsAt, clock, now) : null;
  if (money) return [`Starts again ${money}`];
  return planLimits(account)
    .filter((l) => l.id !== main)
    .map((l) => {
      const refill = refillTime(l.resetsAt, clock, now);
      return `${l.name} ${l.used === null ? "–" : `${shownPct(l.used, mode)}%`}${refill ? `, ${refill}` : ""}`;
    });
}

function Tag({ account, reading, signIn, next }: { account: Account; reading: Reading; signIn: SignIn; next: boolean }) {
  if (signIn.kind === "ended") return <span className="pill r">Signed out</span>;
  if (signIn.kind === "mismatch") return <span className="pill r">Wrong sign-in</span>;
  if (signIn.kind === "ending") return <span className="pill w">Renew</span>;
  if (account.linked) return <span className="pill">Linked</span>;
  if (isPaused(account)) return <span className="pill">Paused</span>;
  const left = leftPct(reading);
  if (left !== null && left <= 0) return <span className="pill w">Empty</span>;
  if (next) return <span className="pill">Next</span>;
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

  const status = statusLine(account, signIn);
  const others = ended ? [] : [subline(account, reading, now, clock), ...otherLimits(account, reading, mode, now, clock)];
  const word = reading.kind === "plan" || reading.kind === "credits" ? mode : reading.kind === "money" ? (reading.money.left === null ? "spent" : "left") : null;

  let amount = "–";
  let fill = 0;
  if (reading.kind === "plan" || reading.kind === "credits") {
    fill = shownPct(reading.limit.used, mode);
    amount = `${fill}%`;
  } else if (reading.kind === "money") {
    const { money } = reading;
    fill = money.leftPct ?? 0;
    amount = dollars(money.left ?? money.spent, money.currency);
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
          {status && <span className="sub">{status}</span>}
          {others.map((text) => <span className="sub" key={text}>{text}</span>)}
        </span>
        {!ended && (
          <span className="pc">
            {amount}
            {word && <small>{word}</small>}
            <span className="sr">, details</span>
          </span>
        )}
      </button>
      {ended || signIn.kind === "ending" ? (
        <button type="button" className="btn p" disabled={locked && busy !== "signIn"} onClick={onSignIn} aria-label={`${ended ? "Sign in to" : "Renew sign-in for"} ${name}`}>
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
