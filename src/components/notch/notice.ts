/** The one thing to know right now, in plain words, with the one thing to do about it. */

import type { NotchData } from "@/components/notch/useNotchData";
import { isOutdated } from "@/lib/limits";
import { ageText, clockText, isMismatched, isSignedOut, signInEndText } from "@/lib/notchFace";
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
  if (active && isMismatched(active)) {
    return {
      title: "Claude Code is signed in as someone else",
      text: "Switch to the account you want and it is put right.",
      tone: "bad",
    };
  }
  if (active && isSignedOut(active)) {
    return {
      title: `${displayName(active)} is signed out`,
      text: "Nothing is lost. Sign in again and it carries on.",
      action: { label: "Sign in", does: "open" },
      tone: "bad",
    };
  }
  if (phase?.kind === "exhausted") {
    const at = refillTime(phase.earliestReset ?? undefined, clock, now);
    return at
      ? { title: `Empty until ${at}`, text: `Every account is empty. The first one resets ${at}.` }
      : { title: "Everything is empty", text: "No reset time is known yet." };
  }
  // Numbers a few minutes old are still good, so a missed check is not worth a warning yet.
  if (outdated || (active ? isOutdated(active) : phase?.kind === "degraded")) {
    const age = active ? ageText(active) : null;
    return {
      title: age ? `Updated ${age} ago` : outdated ? "These numbers may be old" : "No usage data yet",
      text: active?.checksRefused
        ? "Claude is limiting how often usage can be checked. CC Logins tries again by itself."
        : phase?.kind === "degraded" && phase.reason === "usageUnknown"
          ? "Claude sent no numbers this time. CC Logins keeps trying."
          : "Can't reach Claude right now. CC Logins keeps trying.",
      // Asking again sooner only makes the limit last longer.
      action: active?.checksRefused ? undefined : { label: "Try again", does: "check" },
      tone: "warn",
    };
  }
  const ending = active ? signInEndText(active, now) : null;
  if (ending) return { title: null, text: `${ending}.`, action: { label: "Renew", does: "open" }, tone: "warn" };
  if (phase?.kind === "paused") {
    const until = clockText(phase.until, clock, now);
    return {
      title: until ? `Staying here until ${until}` : "Staying here for now",
      text: "Auto-switch starts again after that.",
      action: { label: "Start now", does: "resume" },
    };
  }
  if (phase?.kind === "cooldown") {
    const until = clockText(phase.until, clock, now);
    return { title: null, text: `Just switched. It stays here at least until ${until ?? "a little later"}.` };
  }
  return null;
}
