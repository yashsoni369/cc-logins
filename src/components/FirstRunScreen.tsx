import { useClockFormat } from "@/lib/clockFormat";
import { useNow } from "@/lib/time";
import type { Outlook } from "@/lib/useForecast";
import { aboutClock, clockAt } from "@/lib/words";
import { maskEmail, type Account, type CurrentLogin } from "@/types";
import Icon, { type IconName } from "./Icon";
import Relay, { EmptyRelay } from "./home/Relay";

export type FirstRunAction = "signIn" | "addCurrent" | "autoOn";

interface FirstRunScreenProps {
  accounts: Account[];
  outlook: Outlook;
  auto: boolean;
  /** All user-initiated, never automatic. */
  onAction: (action: FirstRunAction) => void;
  onUseKey: () => void;
  /** Leaves the steps for Home, done or not. */
  onDone: () => void;
  pending: FirstRunAction | null;
  error: string | null;
  /** `undefined` means nobody could tell, which reads as "maybe", never as "no". */
  loginPresent?: boolean;
  currentLogin?: CurrentLogin | null;
}

/** From no account to switching by itself, in three steps. The strip fills up along the way. */
export default function FirstRunScreen(props: FirstRunScreenProps) {
  const { accounts, outlook, auto, onAction, pending, error, loginPresent, currentLogin } = props;
  const now = useNow();
  const clock = useClockFormat();
  const step = accounts.length === 0 ? 1 : accounts.length === 1 ? 2 : auto ? 4 : 3;
  const shown = step >= 3 ? outlook.forecastWith({ autoSwitchEnabled: true }) : outlook.forecast;

  const gap = shown.segments.find((s) => s.account === null);
  const [title, text] = [
    [
      "Never get stopped halfway",
      "Claude gives each account a 5-hour limit (5h) and a weekly limit (7d). CC Logins shows what is left and moves you to another account before one runs out.",
    ],
    [
      gap ? `One account lasts until about ${aboutClock(gap.from, clock)}` : "Your first account is in",
      gap && gap.to < now + 12 * 3_600_000 - 1000
        ? `Then you would wait for the reset at ${clockAt(gap.to, clock)}. A second account fills that gap.`
        : "When it runs out, you wait for it to reset. A second account fills that gap.",
    ],
    ["Two accounts carry you further", "Auto-switch can change accounts for you, with a warning first."],
    ["You're set", "It keeps watch from the edge of your screen. You can close this window."],
  ][step - 1] as [string, string];

  const card = (n: number, icon: IconName, name: string, detail: string, button: string, action: FirstRunAction) => (
    <div className={`stp${step === n ? " next" : step < n ? " wait" : ""}`} key={n}>
      <Icon name={step > n ? "check" : icon} />
      <div>
        <b>
          {name}
          {step > n && <span className="sr">, done</span>}
        </b>
        <span className="s">{detail}</span>
      </div>
      {step === n && (
        <button type="button" className="btn p" disabled={pending !== null && pending !== "signIn"} onClick={() => onAction(pending ?? action)}>
          {pending === action ? (action === "signIn" ? "Waiting…" : "Adding…") : button}
        </button>
      )}
    </div>
  );

  return (
    <div className="welcome">
      <div>
        <h1>{title}</h1>
        <p className="m" style={{ marginTop: 6, maxWidth: "60ch" }}>
          {text}
        </p>
      </div>
      {accounts.some((a) => a.active) ? <Relay accounts={accounts} forecast={shown} now={now} /> : <EmptyRelay now={now} />}
      {error && (
        <p className="note" role="alert">
          {error}
        </p>
      )}
      <div className="steps">
        {loginPresent === false && step === 1
          ? card(1, "signin", "Sign in with Claude", "Opens a Claude window. CC Logins never asks for your password.", "Sign in", "signIn")
          : card(
              1,
              "pc",
              "Use the Claude sign-in on this computer",
              currentLogin
                ? `Signed in as ${maskEmail(currentLogin.email)}. No new sign-in needed.`
                : loginPresent === true ? "Found in Claude Code. No new sign-in needed." : "Adds the account Claude Code uses now.",
              "Use this one",
              "addCurrent",
            )}
        {card(2, "plus", "Add another account", "Opens a Claude window to sign in", "Sign in", "signIn")}
        {card(3, "refresh", "Auto-switch when one runs low", "You get a warning each time", "Turn it on", "autoOn")}
      </div>
      {step === 1 && (
        <details className="why">
          <summary style={{ fontSize: 15 }}>What does CC Logins do with my sign-in?</summary>
          <p>
            It keeps a copy of each sign-in in its own folder on this computer. Switching puts the one you pick where Claude Code looks for it. It also adds
            one setting to Claude Code's settings file, so open chats keep going after a switch. You can turn that off in Settings.
          </p>
          <p>It asks Claude how much is left, and keeps each sign-in fresh so those numbers stay right. It never sees or sends your chats.</p>
          <p>It only switches by itself after you turn that on.</p>
        </details>
      )}
      <div className="row wrap">
        <span className="s m">Everything stays on this computer. No server.</span>
        <span className="sp" />
        {step === 1 && loginPresent !== false && (
          <button type="button" className="btn q" disabled={pending !== null} onClick={() => onAction("signIn")}>
            Sign in to another account
          </button>
        )}
        {step === 1 ? (
          <button type="button" className="btn q" disabled={pending !== null} onClick={props.onUseKey}>
            Use a key instead
          </button>
        ) : step === 4 ? (
          <button type="button" className="btn p" onClick={props.onDone}>
            Go to Home
          </button>
        ) : (
          <button type="button" className="btn q" onClick={props.onDone}>
            Skip for now
          </button>
        )}
      </div>
    </div>
  );
}
