import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode } from "@/lib/displayMode";
import { canSwitchTo, isCompanyPlan, isPaused, isStale, planLimits, readingOf, signInOf, type Reading, type SignIn } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { dollars, endsIn, resetsText } from "@/lib/words";
import { displayName, type Account } from "@/types";
import Avatar, { colourClass } from "../Avatar";
import LimitLines from "../LimitLines";

/** Anything about the account that matters more than its numbers. */
function statusLine(account: Account, signIn: SignIn): string | null {
  if (signIn.kind === "ended") return "Its sign-in ended";
  if (signIn.kind === "mismatch") return "Signed in as someone else";
  if (signIn.kind === "ending") return `Sign-in ${endsIn(signIn.days)}`;
  if (account.linked) return "Kept for its linked folders";
  return isPaused(account) ? "Auto-switch skips this one" : null;
}

/** What an account without 5h, 7d or Fable numbers says instead. */
function dollarLine(account: Account, reading: Reading, now: number, clock: ClockFormat): string {
  if (reading.kind !== "money") return account.checksRefused ? "Claude is limiting checks, trying again" : "No usage data yet";
  const { money } = reading;
  const spent = `${dollars(money.spent, money.currency)} spent`;
  if (money.left === null) return `${spent}${isCompanyPlan(account) ? " this month, no limit" : ", no limit set"}`;
  if (money.left <= 0) return "No credit left";
  const again = resetsText(money.resetsAt, clock, now);
  return `${dollars(money.left, money.currency)} left of ${dollars(money.of ?? 0, money.currency)}${again && !money.prepaid ? `, ${again}` : ""}`;
}

function Tag({ account, signIn, next }: { account: Account; signIn: SignIn; next: boolean }) {
  if (signIn.kind === "ended") return <span className="pill r">Signed out</span>;
  if (signIn.kind === "mismatch") return <span className="pill r">Wrong sign-in</span>;
  if (signIn.kind === "ending") return <span className="pill w">Renew</span>;
  if (account.linked) return <span className="pill">Linked</span>;
  if (isPaused(account)) return <span className="pill">Paused</span>;
  if (next) return <span className="pill">Next</span>;
  return null;
}

/** Another account, as a plain row: its limits in lines, and a switch button. */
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
  const limits = planLimits(account);
  const old = isStale(account) || ended;

  return (
    <div className={`ac ${colourClass(account)}${isPaused(account) ? " off" : ""}`} style={{ viewTransitionName: `acc-${account.number}` }}>
      <button type="button" className="go" onClick={onOpen}>
        <Avatar account={account} small />
        <span className="who">
          <span className="nm">
            <span>{name}</span> <Tag account={account} signIn={signIn} next={next} />
          </span>
          {status && <span className="sub">{status}</span>}
          {limits.length > 0 ? <LimitLines account={account} mode={mode} clock={clock} now={now} old={old} /> : !ended && <span className="sub">{dollarLine(account, reading, now, clock)}</span>}
          {reading.kind === "credits" && (
            <span className="sub">
              {reading.money.left === null ? "Paying as you go, the plan is used up" : `${dollars(reading.money.left, reading.money.currency)} of credits left`}
            </span>
          )}
          <span className="sr">, details</span>
        </span>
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
