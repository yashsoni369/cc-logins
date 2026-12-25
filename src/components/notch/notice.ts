/** The one thing to know right now, in plain words, with the one thing to do about it. */

import type { NotchData } from "@/components/notch/useNotchData";
import { ageText, clockText, isMismatched, isSignedOut, isStale, signInEndText } from "@/lib/notchFace";
import { refillTime } from "@/lib/words";
import { displayName } from "@/types";

export interface Notice {
  /** Replaces "What's left" at the top. Null keeps it. */
  title: string | null;
  text?: string;
  /** The exact reason, for whoever helps fix it. */
  detail?: string;
  action?: { label: string; does: "open" | "check" | "resume" };
  tone?: "warn" | "bad";
}

export function noticeFor(data: NotchData, now: number): Notice | null {
  const { phase, active, accounts, clock, outdated } = data;
  const nameOf = (number: number) => {
    const account = accounts.find((a) => a.number === number);
    return account ? displayName(account) : `account ${number}`;
  };

  if (phase?.kind === "recoveryRequired") {
    return {
      title: "Needs a restart",
      text: "A switch stopped halfway. Your accounts are safe. Restart CC Logins and it will finish the job.",
      detail: phase.detail,
      action: { label: "Open CC Logins", does: "open" },
      tone: "bad",
    };
  }
  if (phase?.kind === "switching") return { title: `Switching to ${nameOf(phase.to)}` };
  if (active && (isSignedOut(active) || isMismatched(active))) {
    return {
      title: `${displayName(active)} is signed out`,
      text: isMismatched(active)
        ? "The sign-in saved here belongs to another account."
        : "Nothing is lost. Sign in again and it carries on.",
      action: { label: "Sign in", does: "open" },
      tone: "bad",
    };
  }
  if (phase?.kind === "exhausted") {
    const at = refillTime(phase.earliestReset ?? undefined, clock, now);
    return at
      ? { title: `Empty until ${at}`, text: `Every account is empty. The first one refills ${at}.` }
      : { title: "Everything is empty", text: "No refill time is known yet." };
  }
  if (phase?.kind === "degraded" || outdated || (active && isStale(active))) {
    const age = active ? ageText(active) : null;
    return {
      title: age ? `Reading is ${age} old` : outdated ? "Reading may be old" : "Can't read what's left",
      text:
        phase?.kind === "degraded" && phase.reason === "usageUnknown"
          ? "Claude sent no numbers this time. CC Logins keeps trying."
          : "Can't reach Claude right now. CC Logins keeps trying.",
      action: { label: "Try again", does: "check" },
      tone: "warn",
    };
  }
  const ending = active ? signInEndText(active, now) : null;
  if (ending) return { title: null, text: `${ending}.`, action: { label: "Renew", does: "open" }, tone: "warn" };
  if (phase?.kind === "paused") {
    const until = clockText(phase.until, clock, now);
    return {
      title: until ? `Staying here until ${until}` : "Staying here for now",
      text: "Switching for you starts again after that.",
      action: { label: "Start now", does: "resume" },
    };
  }
  if (phase?.kind === "cooldown") {
    const until = clockText(phase.until, clock, now);
    return { title: null, text: `Just switched. It stays here at least until ${until ?? "a little later"}.` };
  }
  return null;
}
