/** The one thing to know on Home, with the one thing to do beside it. Pure. */

import { handover, type Forecast } from "@/lib/forecast";
import { isEmpty, isPaused, leftPct, readingOf, signInOf } from "@/lib/limits";
import type { DisplayMode } from "@/lib/displayMode";
import type { ClockFormat } from "@/lib/time";
import { aboutClock, clockAt, dayOrTime, dollars, duration, endsIn, shownPct } from "@/lib/words";
import { displayName, isApiAccount, maskEmail, type Account, type DaemonPhase } from "@/types";

export type HeadAction =
  | { do: "add" | "addCurrent" | "restart" | "retry" | "stay" | "autoOn" | "resume"; label: string; main?: boolean }
  | { do: "switch" | "use" | "signIn"; account: number; label: string; main?: boolean };

export interface Headline {
  title: string;
  text: string;
  actions: HeadAction[];
}

export interface HeadlineInput {
  accounts: Account[];
  forecast: Forecast;
  phase: DaemonPhase | undefined;
  auto: boolean;
  countFable: boolean;
  /** Numbers could not be read just now. */
  offline: boolean;
  /** Who "Switch" should offer first. */
  next: Account | null;
  now: number;
  clock: ClockFormat;
  mode: DisplayMode;
  /** The email Claude Code is signed in as, when it isn't in the list. */
  unlisted?: string | null;
}

const ADD: HeadAction = { do: "add", label: "Add account" };

/** "39% left" or "61% used", "$142 left", or null with no reading. */
export function amountText(account: Account, countFable: boolean, mode: DisplayMode): string | null {
  const r = readingOf(account, countFable);
  if (r.kind === "none") return null;
  if (r.kind === "plan") return `${shownPct(r.limit.used, mode)}% ${mode}`;
  const { money } = r;
  return money.left === null ? `${dollars(money.spent, money.currency)} spent` : `${dollars(money.left, money.currency)} left`;
}

/** Why auto-switch moves on: "is 85% used", "has 15% left". */
function standing(account: Account | undefined, countFable: boolean, mode: DisplayMode): string {
  const r = account ? readingOf(account, countFable) : null;
  if (r?.kind === "credits") return "is on paid credits";
  if (r?.kind !== "plan") return "is almost empty";
  if (isEmpty(r)) return "is empty";
  return mode === "used" ? `is ${shownPct(r.limit.used, mode)}% used` : `has ${shownPct(r.limit.used, mode)}% left`;
}

export function headline(input: HeadlineInput): Headline {
  const { accounts, forecast, phase, auto, countFable, offline, next, now, clock, mode } = input;
  const byNumber = new Map(accounts.map((a) => [a.number, a]));
  const nameOf = (n: number | null | undefined) => {
    const a = n == null ? undefined : byNumber.get(n);
    return a ? displayName(a) : "another account";
  };
  const active = accounts.find((a) => a.active) ?? null;
  const { segments } = forecast;
  const horizon = segments[segments.length - 1]?.to ?? now;

  if (phase?.kind === "recoveryRequired") {
    return {
      title: "A switch stopped halfway",
      text: "Your accounts are safe. Restart CC Logins and it will finish the job.",
      actions: [{ do: "restart", label: "Restart now", main: true }],
    };
  }

  if (phase?.kind === "warning") {
    const seconds = Math.max(0, Math.ceil((Date.parse(phase.deadline) - now) / 1000));
    const when = seconds > 90 ? `in ${Math.ceil(seconds / 60)} minutes` : seconds > 0 ? `in ${seconds} second${seconds === 1 ? "" : "s"}` : "now";
    return {
      title: `Moving you to ${nameOf(phase.to)} ${when}`,
      text: `${nameOf(phase.from)} ${standing(byNumber.get(phase.from), countFable, mode)}. Your open chats carry on.`,
      actions: [
        { do: "stay", label: "Stay for 1 hour" },
        { do: "switch", account: phase.to, label: "Switch now", main: true },
      ],
    };
  }
  if (phase?.kind === "switching") {
    return { title: `Moving you to ${nameOf(phase.to)}`, text: "This takes a few seconds. Your open chats carry on.", actions: [] };
  }

  if (offline) {
    const refused = active?.checksRefused ?? false;
    const read = active?.usageFetchedAt ? Date.parse(active.usageFetchedAt) : Number.NaN;
    const from = Number.isFinite(read) ? `These numbers are from ${dayOrTime(active?.usageFetchedAt, clock, now)}. ` : "";
    return {
      title: refused ? "Claude is limiting usage checks right now" : "Can't reach Claude right now",
      text: `${from}CC Logins ${refused ? "tries again by itself" : "keeps trying"}, and auto-switch waits until it gets new ones.`,
      // Asking again sooner only makes the limit last longer.
      actions: refused ? [] : [{ do: "retry", label: "Try again", main: true }],
    };
  }

  if (!active && input.unlisted) {
    return {
      title: `${maskEmail(input.unlisted)} isn't in your list yet`,
      text: "Claude Code is signed in to it now. Add it to see how much is left, and to switch back to it later.",
      actions: [ADD, { do: "addCurrent", label: "Add this one", main: true }],
    };
  }

  if (!active) {
    return {
      title: "None of your accounts is in use",
      text: "Claude Code is signed out, or signed in to an account that isn't here. Pick one below to use it.",
      actions: [ADD],
    };
  }

  const name = displayName(active);
  const reading = readingOf(active, countFable);
  const signIn = signInOf(active, now);

  if (signIn.kind === "ended") {
    return {
      title: `${name} is signed out`,
      text: "It is the account in use. Sign in again and it carries on. It takes a minute.",
      actions: [{ do: "signIn", account: active.number, label: "Sign in", main: true }],
    };
  }

  if (signIn.kind === "mismatch") {
    return {
      title: "Claude Code is signed in as someone else",
      text: `It should be on ${name}, but its sign-in belongs to a different account. Switch to the account you want and it is put right.`,
      actions: next ? [ADD, { do: "switch", account: next.number, label: `Switch to ${displayName(next)}`, main: true }] : [ADD],
    };
  }

  const first = segments[0];
  if (first && first.account === null) {
    const until = first.to < horizon ? clockAt(first.to, clock) : null;
    const spare = accounts.find((a) => {
      const left = isPaused(a) && !a.active ? leftPct(readingOf(a, countFable)) : null;
      return left !== null && left > 0;
    });
    const refill = segments.find((s) => s.account !== null)?.account;
    if (spare) {
      const wait = until ? ` Or wait: ${nameOf(refill)} resets in ${duration(first.to - now)}.` : "";
      return {
        title: until ? `Your accounts are empty until ${until}` : "Your accounts are empty",
        text: `${displayName(spare)} is paused but has ${amountText(spare, countFable, "left")}.${wait}`,
        actions: [ADD, { do: "use", account: spare.number, label: `Use ${displayName(spare)}`, main: true }],
      };
    }
    if (!auto && next && !isEmpty(readingOf(next, countFable))) {
      return {
        title: `${name} is empty`,
        text: `${displayName(next)} is the best one to move to.`,
        actions: [ADD, { do: "switch", account: next.number, label: `Switch to ${displayName(next)}`, main: true }],
      };
    }
    return {
      title: until ? `Everything is empty until ${until}` : "Everything is empty for now",
      text: until
        ? `${nameOf(refill)} resets first, in ${duration(first.to - now)}.${auto && refill !== active.number ? " Auto-switch will move you there." : ""}`
        : "Nothing resets in the next 12 hours. Add an account to carry on.",
      actions: [{ ...ADD, main: !until }],
    };
  }

  // Sign-ins that ended or are about to, the most urgent first. Paused accounts can wait.
  const due = accounts
    .filter((a) => !isPaused(a))
    .map((a) => ({ a, s: signInOf(a, now) }))
    .filter(({ s }) => s.kind === "ended" || s.kind === "ending")
    .sort((x, y) => (x.s.kind === "ending" ? x.s.days : -1) - (y.s.kind === "ending" ? y.s.days : -1))[0];
  if (due) {
    const who = displayName(due.a);
    const ended = due.s.kind === "ended";
    return {
      title: due.s.kind === "ending" ? `${who}'s sign-in ${endsIn(due.s.days)}` : `${who} is signed out`,
      text: "Claude asks for a fresh sign-in every few weeks. It takes a minute.",
      actions: [{ do: "signIn", account: due.a.number, label: ended ? "Sign in" : "Renew sign-in", main: true }],
    };
  }

  // The move is due: the strip below already starts with the next account.
  if (auto && first && first.account !== null && first.account !== active.number) {
    return {
      title: `${nameOf(first.account)} takes over now`,
      text: isApiAccount(active)
        ? `${name} costs money per use, and ${nameOf(first.account)} still has room in its plan.`
        : `${name} ${standing(active, countFable, mode)}. Your open chats carry on.`,
      actions: [ADD, { do: "stay", label: "Stay for 1 hour" }],
    };
  }

  const paying = isApiAccount(active) || reading.kind === "credits";
  if (paying && next && readingOf(next, countFable).kind === "plan") {
    return {
      title: reading.kind === "credits" ? `${name} is on paid credits now` : `You're paying per use on ${name}`,
      text: `${displayName(next)} still has ${amountText(next, countFable, "left")}, and that is already part of its plan.`,
      actions: [{ do: "switch", account: next.number, label: `Switch to ${displayName(next)}`, main: true }],
    };
  }

  const onHold = phase?.kind === "paused" ? ` Auto-switch is paused until ${clockAt(Date.parse(phase.until), clock)}.` : "";
  const hold: HeadAction[] = onHold ? [{ do: "resume", label: "Resume auto-switch", main: true }] : [];
  const amount = amountText(active, countFable, mode);

  if (first && !first.sure) {
    const why =
      forecast.unsure === "noReading"
        ? "Claude has not sent its usage yet, so there is no estimate."
        : forecast.unsure === "idle"
          ? "You haven't used much in the last few hours, so there is no estimate. It comes back as you work."
          : forecast.unsure === "credits"
            ? "Its plan is empty, so extra use is paid for from its credits."
            : "There is too little use to say how long that lasts. The estimate appears after about 15 minutes of work.";
    return {
      title: amount ? `You're on ${name}, ${amount}` : `You're on ${name}`,
      text: `${why}${onHold}`,
      actions: auto || onHold ? [ADD, ...hold] : [ADD, { do: "autoOn", label: "Turn on auto-switch", main: true }],
    };
  }

  const { gapAt } = forecast;
  const how = forecast.average ? " This estimate uses your average since the last reset." : "";
  if (auto) {
    if (gapAt !== null) {
      return {
        title: `You're covered until about ${aboutClock(gapAt, clock)}`,
        text: `Add an account${accounts.some((a) => isPaused(a)) ? " or resume a paused one" : ""} to keep going after that.${how}${onHold}`,
        actions: [ADD, ...hold],
      };
    }
    const move = handover(forecast, active.number);
    const unsureFrom = segments.find((s) => !s.sure)?.from ?? null;
    const text =
      move !== null
        ? move.from - now < 5 * 60_000
          ? `${name} ${standing(active, countFable, mode)}, so ${nameOf(move.account)} takes over now.`
          : `${name} carries you until about ${aboutClock(move.from, clock)}, then ${nameOf(move.account)} takes over.`
        : reading.kind === "money" && reading.money.left === null
          ? `${name} has no limit. It only costs money.`
          : `${name} lasts that long by itself.`;
    return {
      title:
        unsureFrom === null ? "You're covered for the next 12 hours" : `You're covered until at least ${aboutClock(unsureFrom, clock)}`,
      text: `${text}${how}${onHold}`,
      actions: [ADD, ...hold],
    };
  }

  return {
    title: gapAt !== null ? `${name} runs out about ${aboutClock(gapAt, clock)}` : `${name} lasts the next 12 hours`,
    text: `Auto-switch is off.${next ? ` ${displayName(next)} is the best one to move to.` : ""}${how}`,
    actions: [ADD, { do: "autoOn", label: "Turn on auto-switch", main: true }],
  };
}
