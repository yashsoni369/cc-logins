/**
 * Forward-looking readouts for Home, Settings and the popover: which account
 * auto-switch would pick next, when the account in use is projected to hit a
 * limit, and where the week should be by now.
 *
 * Everything here is a *prediction* and every caller labels it as one. The
 * backend's daemon phase stays the authority on what auto-switch is actually
 * doing; nothing in this module triggers or schedules anything.
 */

import { accountBurn } from "@/lib/runway";
import {
  bindingUtilisation,
  bindingWindow,
  headroom,
  isApiAccount,
  isEnterprise,
  isOutOfCredit,
  type Account,
  type Sample,
  type Settings,
} from "@/types";

export type Strategy = Settings["strategy"];

/**
 * Mirrors `Account::is_automatic_target` (src-tauri/src/model.rs): never the
 * account in use, only an `ok` reading, and only with known, positive headroom.
 */
export function isAutomaticTarget(account: Account): boolean {
  if (account.active || account.usageStatus !== "ok") return false;
  const h = headroom(account.usage);
  return h !== null && h > 0;
}

/**
 * The last resort, mirroring `pick_pay_as_you_go_fallback`: an API account,
 * which spends real money, only once every subscription that could be used
 * (the one in use included) is *known* to be at its limit. An unknown reading
 * is never enough.
 */
function payAsYouGoFallback(accounts: Account[]): Account | null {
  const usable = (a: Account) =>
    a.active || (a.usageStatus !== "disabled" && a.usageStatus !== "reloginrequired");
  const subscriptions = accounts.filter((a) => !isApiAccount(a) && usable(a));
  if (subscriptions.length === 0) return null;
  const allSpent = subscriptions.every((a) => {
    const h = headroom(a.usage);
    return h !== null && h <= 0;
  });
  if (!allSpent) return null;
  return (
    accounts.find((a) => !a.active && isApiAccount(a) && a.usageStatus === "payAsYouGo" && !isOutOfCredit(a)) ?? null
  );
}

/** Epoch ms of the weekly reset, or +∞ when unknown or already past (as `seven_day_reset_ts`). */
function weeklyResetMs(account: Account, now: number): number {
  const iso = account.usage?.sevenDay?.resetsAt;
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) && ms > now ? ms : Number.POSITIVE_INFINITY;
}

/**
 * The account auto-switch would move to under `strategy`, mirroring
 * `switcher::pick_target`. `accounts` must be in the backend's rotation order,
 * which is the order the snapshot lists them in.
 */
export function predictTarget(accounts: Account[], strategy: Strategy, now: number): Account | null {
  const candidates = accounts.filter(isAutomaticTarget);
  if (candidates.length === 0) return payAsYouGoFallback(accounts);
  if (strategy === "next-available") return candidates[0] ?? null;

  let best: Account | null = null;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const gain = (headroom(candidate.usage) ?? 0) - (headroom(best.usage) ?? 0);
    if (strategy === "consume-first") {
      const a = weeklyResetMs(candidate, now);
      const b = weeklyResetMs(best, now);
      if (a < b || (a === b && gain > 0)) best = candidate;
    } else if (gain > 0) {
      // Ties keep the earlier slot, like the backend's `>=` comparison.
      best = candidate;
    }
  }
  return best;
}

/** The order after moving slot `number` one place up (-1) or down (+1). */
export function moveInOrder(accounts: Account[], number: number, direction: -1 | 1): number[] {
  const ids = accounts.map((a) => a.number);
  const i = ids.indexOf(number);
  const j = i + direction;
  if (i === -1 || j < 0 || j >= ids.length) return ids;
  const swapped = ids[j] as number;
  ids[j] = number;
  ids[i] = swapped;
  return ids;
}

export interface Projection {
  /** Epoch ms the limiting window is projected to reach the target %, or null when unknowable. */
  at: number | null;
  /** Epoch ms that window resets, when known. */
  resetsAt: number | null;
  /** True when the projection lands before the reset — it will actually cut you off. */
  beforeReset: boolean;
}

/**
 * When the account's limiting window reaches `atPct` at its recent burn rate.
 *
 * Reuses `accountBurn` so this and the pooled runway can never disagree on
 * the rate. Flat, falling or unmeasured usage is unknown — never "lasts
 * forever" — and a monthly spend cap is out of scope for an hourly
 * projection, exactly as in `pooledRunway`.
 */
export function projectLimit(account: Account, samples: Sample[], now: number, atPct = 100): Projection {
  const binding = bindingWindow(account.usage);
  const resetMs = binding?.resetsAt ? Date.parse(binding.resetsAt) : Number.NaN;
  const resetsAt = Number.isFinite(resetMs) ? resetMs : null;
  const unknown: Projection = { at: null, resetsAt, beforeReset: false };
  if (isEnterprise(account.usage)) return unknown;
  const util = bindingUtilisation(account.usage);
  if (util === null) return unknown;
  if (util >= atPct) return { at: now, resetsAt, beforeReset: resetsAt === null || now < resetsAt };
  const { pctPerHour } = accountBurn(samples, now);
  if (pctPerHour === null || !(pctPerHour > 0)) return unknown;
  const at = now + ((atPct - util) / pctPerHour) * 3_600_000;
  return { at, resetsAt, beforeReset: resetsAt === null || at < resetsAt };
}

/**
 * Where weekly utilisation *should* be by now (0..100), for the pace tick.
 * The server's own `expectedPct` wins; otherwise it is derived from how much
 * of the 7-day window has elapsed.
 */
export function weeklyPaceMark(usage: Account["usage"], now: number): number | null {
  const week = usage?.sevenDay;
  if (!week) return null;
  if (week.expectedPct != null && Number.isFinite(week.expectedPct)) {
    return Math.max(0, Math.min(100, week.expectedPct));
  }
  const ms = week.resetsAt ? Date.parse(week.resetsAt) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const remaining = (ms - now) / (7 * 86_400_000);
  if (remaining < 0 || remaining > 1) return null;
  return (1 - remaining) * 100;
}
