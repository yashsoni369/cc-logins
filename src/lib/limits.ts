/** What an account has left, read once for every screen.
 * Pure. A window the app could not read is `null`, never 0. */

import { isApiAccount, type Account } from "@/types";

export interface PlanLimit {
  id: string;
  kind: "fiveHour" | "week" | "model";
  name: string;
  /** 0..100, or null when the account has this limit but no number came back. */
  used: number | null;
  resetsAt?: string;
}

export interface Money {
  spent: number;
  /** The limit or prepaid balance it counts against; null when there is none. */
  of: number | null;
  left: number | null;
  leftPct: number | null;
  currency: string;
  resetsAt?: string;
  /** Counted from this computer rather than reported by Claude. */
  estimate: boolean;
  /** `of` is a prepaid balance, not a monthly limit. */
  prepaid: boolean;
}

export type Reading =
  | { kind: "plan"; limit: PlanLimit & { used: number } }
  | { kind: "credits"; limit: PlanLimit & { used: number }; money: Money }
  | { kind: "money"; money: Money }
  | { kind: "none" };

const clampPct = (v: number) => Math.max(0, Math.min(100, v));

export function planLimits(account: Account): PlanLimit[] {
  const u = account.usage;
  if (!u || isApiAccount(account)) return [];
  const out: PlanLimit[] = [];
  const add = (kind: "fiveHour" | "week", name: string, w: { pct: number; resetsAt?: string } | undefined, unread: boolean) => {
    if (unread) out.push({ id: kind, kind, name, used: null, resetsAt: w?.resetsAt });
    else if (w) out.push({ id: kind, kind, name, used: clampPct(w.pct), resetsAt: w.resetsAt });
  };
  add("fiveHour", "5h", u.fiveHour, u.unread?.includes("fiveHour") ?? false);
  add("week", "7d", u.sevenDay, u.unread?.includes("sevenDay") ?? false);
  const scoped = [...(u.scoped ?? [])].sort((a, b) => Number(/fable/i.test(b.name)) - Number(/fable/i.test(a.name)));
  for (const s of scoped) {
    out.push({ id: `model:${s.name}`, kind: "model", name: s.name, used: clampPct(s.pct), resetsAt: s.resetsAt });
  }
  return out;
}

/** At this much left or less, a number turns amber. Red means used up. */
export const LOW = 25;

export const toneOf = (left: number | null): "ok" | "warn" | "bad" => (left === null || left > LOW ? "ok" : left > 0 ? "warn" : "bad");

export const isFable = (limit: PlanLimit) => limit.kind === "model" && /fable/i.test(limit.name);

/** Whether this limit decides when to move: Fable only when "I mostly use Fable" is on. Mirrors `Usage::limiting_scoped`. */
export const counts = (limit: PlanLimit, countFable: boolean) => countFable || !isFable(limit);

/** The limit that stops you first, or null when none of them could be read. */
export function mainLimit(account: Account, countFable: boolean): (PlanLimit & { used: number }) | null {
  let main: (PlanLimit & { used: number }) | null = null;
  for (const limit of planLimits(account)) {
    if (limit.used === null || !counts(limit, countFable)) continue;
    if (!main || limit.used > main.used) main = { ...limit, used: limit.used };
  }
  return main;
}

export function moneyOf(account: Account): Money | null {
  if (isApiAccount(account)) {
    const b = account.billing;
    if (!b) return null;
    const base = { spent: b.monthToDateUsd, currency: "USD", resetsAt: b.resetsAt, estimate: b.source === "estimate" };
    const byLimit = b.monthlyLimitUsd != null ? Math.max(0, b.monthlyLimitUsd - b.monthToDateUsd) : null;
    const byBalance = b.balanceLeftUsd != null ? Math.max(0, b.balanceLeftUsd) : null;
    if (byBalance !== null && (byLimit === null || byBalance < byLimit)) {
      const of = b.prepaidBalanceUsd ?? null;
      return { ...base, of, left: byBalance, leftPct: of ? clampPct((byBalance / of) * 100) : byBalance > 0 ? 100 : 0, prepaid: true };
    }
    if (byLimit !== null && b.monthlyLimitUsd != null) {
      const of = b.monthlyLimitUsd;
      return { ...base, of, left: byLimit, leftPct: of > 0 ? clampPct((byLimit / of) * 100) : 0, prepaid: false };
    }
    return { ...base, of: null, left: null, leftPct: null, prepaid: false };
  }
  const { spend, openSpend } = account.usage ?? {};
  if (spend) {
    const left = Math.max(0, spend.limit - spend.used);
    return {
      spent: spend.used,
      of: spend.limit,
      left,
      leftPct: clampPct(100 - spend.pct),
      currency: spend.currency || "USD",
      resetsAt: spend.resetsAt,
      estimate: false,
      prepaid: false,
    };
  }
  if (openSpend) {
    return {
      spent: openSpend.used,
      of: null,
      left: null,
      leftPct: null,
      currency: openSpend.currency || "USD",
      resetsAt: openSpend.resetsAt,
      estimate: false,
      prepaid: false,
    };
  }
  return null;
}

/** A company plan billed in dollars: a sign-in, but no 5-hour or weekly limit. */
export function isCompanyPlan(account: Account): boolean {
  return !isApiAccount(account) && planLimits(account).length === 0 && moneyOf(account) !== null;
}

export function readingOf(account: Account, countFable: boolean): Reading {
  const money = moneyOf(account);
  if (isApiAccount(account) || isCompanyPlan(account)) return money ? { kind: "money", money } : { kind: "none" };
  const limit = mainLimit(account, countFable);
  if (!limit) return { kind: "none" };
  if (limit.used >= 100 && money && (money.left === null || money.left > 0)) return { kind: "credits", limit, money };
  return { kind: "plan", limit };
}

/** Percent left, or null when there is no limit to be a percent of, or no reading. */
export function leftPct(reading: Reading): number | null {
  if (reading.kind === "plan") return 100 - reading.limit.used;
  if (reading.kind === "none") return null;
  return reading.money.leftPct;
}

/** Nothing left to use now. An unknown reading is never "empty". */
export const isEmpty = (reading: Reading): boolean => leftPct(reading) === 0;

export const isPaused = (account: Account) => account.usageStatus === "disabled";
export const isStale = (account: Account) =>
  account.usageStatus === "stale" || account.usageStatus === "unavailable" || account.usageStatus === "error";

/** After this long without a fresh reading, the screens say so. */
const OLD_READING_SECONDS = 600;

/** The numbers are old enough to warn about, or there are none to show. */
export const isOutdated = (account: Account) =>
  isStale(account) && (!account.usage || (account.usageAgeSeconds ?? 0) >= OLD_READING_SECONDS);

export type SignIn =
  | { kind: "ended" }
  /** Claude Code's sign-in on this computer belongs to another account. */
  | { kind: "mismatch" }
  | { kind: "ending"; days: number }
  | { kind: "good"; days: number }
  | { kind: "unknown" };

/** Days of warning before a sign-in ends. */
export const SIGN_IN_WARN_DAYS = 7;

export function signInOf(account: Account, now: number): SignIn {
  if (account.usageStatus === "reloginrequired" || account.usageStatus === "expired") return { kind: "ended" };
  if (account.usageStatus === "foreigncredential") return { kind: "mismatch" };
  const ends = account.loginExpiresAt ? Date.parse(account.loginExpiresAt) : Number.NaN;
  if (!Number.isFinite(ends)) return { kind: "unknown" };
  const days = Math.max(0, Math.floor((ends - now) / 86_400_000));
  return days <= SIGN_IN_WARN_DAYS ? { kind: "ending", days } : { kind: "good", days };
}

/** Can be moved to by hand right now. */
export function canSwitchTo(account: Account, countFable: boolean): boolean {
  if (account.active || account.linked || account.usageStatus === "reloginrequired" || account.usageStatus === "expired") return false;
  return !isEmpty(readingOf(account, countFable));
}
