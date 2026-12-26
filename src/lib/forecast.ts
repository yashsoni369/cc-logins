/** Who carries the next hours, from readings, refill times and pace. Pure: `now` is passed in.
 * One person works at one pace, so it moves with them. Thin data gives `sure: false`, never a time. */

import { counts, isFable, isPaused, moneyOf, planLimits, signInOf, type PlanLimit } from "@/lib/limits";
import { averagePace } from "@/lib/runway";
import { isApiAccount, isOutOfCredit, type Account, type Sample, type Settings } from "@/types";

const HOUR = 3_600_000;
const FIVE_HOURS = 5 * HOUR;
/** Shorter than this, two readings are not a pace. */
const MIN_SPAN = 15 * 60_000;
const PACE_WINDOW = 3 * HOUR;

export interface ForecastSegment {
  /** Null when nothing is left to use. */
  account: number | null;
  from: number;
  to: number;
  /** False when there is not enough data to say how long it lasts. */
  sure: boolean;
  /** The plan is empty and paid credits carry it. */
  credits: boolean;
}

export type Unsure = "thin" | "idle" | "noReading" | "credits" | null;

export interface Forecast {
  segments: ForecastSegment[];
  /** When nothing is left, or null when that does not happen in view. */
  gapAt: number | null;
  /** Why the first unsure segment is unsure. */
  unsure: Unsure;
  /** The pace is the average since the last refill, not one measured in the last hours. */
  average: boolean;
}

export interface ForecastInput {
  accounts: Account[];
  samplesOf: (account: Account) => Sample[];
  now: number;
  hours: number;
  auto: boolean;
  /** Before this, switching for you is on hold (paused, or just switched). */
  autoFrom?: number;
  settings: Pick<Settings, "threshold" | "strategy" | "cooldownSeconds" | "hysteresisPct" | "countFable">;
}

interface Pace {
  fiveHour: number | null;
  week: number | null;
  fable: number | null;
  money: number | null;
  average: boolean;
}

type Field = (s: Sample) => number | null | undefined;

const fableOf: Field = (s) => s.scoped.find((m) => /fable/i.test(m.name))?.pct;

/** Points per hour since the latest refill, or null when there is too little to go on. */
function slope(samples: Sample[], pick: Field, now: number, since: number, untilLastRise = false): number | null {
  let pts = samples
    .map((s) => ({ t: Date.parse(s.timestamp), v: pick(s) }))
    .filter((p): p is { t: number; v: number } => p.v != null && Number.isFinite(p.v) && p.t <= now && p.t >= Math.max(since, now - PACE_WINDOW))
    .sort((a, b) => a.t - b.t);
  let start = 0;
  let lastRise = 0;
  pts.forEach((p, i) => {
    const prev = pts[i - 1];
    if (!prev) return;
    if (p.v < prev.v - 1) start = i;
    if (p.v > prev.v) lastRise = i;
  });
  pts = pts.slice(start, untilLastRise ? lastRise + 1 : undefined);
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last || last.t - first.t < MIN_SPAN || now - last.t > HOUR) return null;
  return Math.max(0, (last.v - first.v) / ((last.t - first.t) / HOUR));
}

/** When this limit was last full. Readings from before that would skew the pace. */
function lastRefill(limit: PlanLimit | undefined): number {
  const reset = limit?.resetsAt ? Date.parse(limit.resetsAt) : Number.NaN;
  return Number.isFinite(reset) ? reset - (limit?.kind === "fiveHour" ? FIVE_HOURS : 7 * 24 * HOUR) : Number.NEGATIVE_INFINITY;
}

/** How far the week moves for each point of the 5-hour limit, over everything measured. */
function weekPerFiveHour(samples: Sample[]): number | null {
  const sorted = [...samples].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  let five = 0;
  let week = 0;
  sorted.forEach((s, i) => {
    const prev = sorted[i - 1];
    if (prev?.fiveHourPct == null || prev.sevenDayPct == null || s.fiveHourPct == null || s.sevenDayPct == null) return;
    five += Math.max(0, s.fiveHourPct - prev.fiveHourPct);
    week += Math.max(0, s.sevenDayPct - prev.sevenDayPct);
  });
  return five >= 10 ? week / five : null;
}

function measurePace(active: Account, others: Account[], samplesOf: ForecastInput["samplesOf"], now: number): Pace {
  const own = samplesOf(active);
  const limits = planLimits(active);
  let average = false;
  const rate = (pick: Field, isIt: (l: PlanLimit) => boolean): number | null => {
    const mine = slope(own, pick, now, lastRefill(limits.find(isIt)));
    if (mine !== null && mine > 0) return mine;
    const limit = limits.find(isIt);
    const usual = limit?.used == null ? null : averagePace(limit.used, limit.resetsAt, limit.kind === "fiveHour" ? FIVE_HOURS : 7 * 24 * HOUR, now);
    // Just switched: the same person was working somewhere else until now.
    const borrowed = others.map((a) => slope(samplesOf(a), pick, now, lastRefill(planLimits(a).find(isIt)), true)).filter((v): v is number => v !== null && v > 0);
    if (mine === null && borrowed.length) return Math.max(...borrowed);
    if (usual !== null && usual > 0) average = true;
    return usual ?? mine;
  };
  const fiveHour = rate((s) => s.fiveHourPct, (l) => l.kind === "fiveHour");
  let week = rate((s) => s.sevenDayPct, (l) => l.kind === "week");
  // The week often arrives in whole points, so a slow climb can look flat.
  const ratio = weekPerFiveHour(own) ?? others.map((a) => weekPerFiveHour(samplesOf(a))).find((r) => r !== null) ?? null;
  if (fiveHour !== null && ratio !== null) week = Math.max(week ?? 0, fiveHour * ratio);
  const fable = rate(fableOf, isFable);
  return { fiveHour, week, fable, money: slope(own, (s) => s.bindingPct, now, Number.NEGATIVE_INFINITY), average };
}

/** Other models' limits have no measured pace. */
function paceOf(limit: PlanLimit, pace: Pace): number | null {
  if (limit.kind === "fiveHour") return pace.fiveHour;
  if (limit.kind === "week") return pace.week;
  return isFable(limit) ? pace.fable : null;
}

interface SimLimit {
  used: number;
  resetAt: number | null;
  span: number;
  rate: number | null;
}

interface Sim {
  number: number;
  api: boolean;
  /** Billed in dollars, so an unmoving number is normal rather than idle. */
  money: boolean;
  limits: SimLimit[];
  known: boolean;
  usable: boolean;
  credits: boolean;
  /** Dollars left are fewer than a usual day's spend. */
  thinMoney: boolean;
}

function toSim(account: Account, pace: Pace, countFable: boolean, now: number): Sim {
  const usable = !isPaused(account) && !account.linked && (account.usageStatus === "ok" || account.usageStatus === "stale");
  const resetMs = (iso: string | undefined) => {
    const ms = iso ? Date.parse(iso) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  const base = { number: account.number, usable, credits: false, thinMoney: false };
  const money = moneyOf(account);

  // Signed out, its last numbers say nothing about what it can still carry.
  if (signInOf(account, now).kind === "ended") return { ...base, api: false, money: false, known: false, usable: false, limits: [] };

  if (isApiAccount(account)) {
    const b = account.billing;
    const thinMoney = money?.left != null && b != null && money.left < b.last7dUsd / 7;
    const usableApi = account.usageStatus === "payAsYouGo" && !isOutOfCredit(account);
    const limits = isOutOfCredit(account) ? [{ used: 100, resetAt: null, span: 30 * 24 * HOUR, rate: 0 }] : [];
    return { ...base, api: true, money: true, known: true, usable: usableApi, limits, thinMoney };
  }

  const read = planLimits(account).filter((l): l is PlanLimit & { used: number } => l.used !== null && counts(l, countFable));
  if (read.length === 0) {
    if (money === null) return { ...base, api: false, money: false, known: false, usable: false, limits: [] };
    const limits =
      money.leftPct === null
        ? []
        : [{ used: 100 - money.leftPct, resetAt: resetMs(money.resetsAt), span: 30 * 24 * HOUR, rate: pace.money }];
    return { ...base, api: false, money: true, known: true, limits };
  }
  const limits = read.map((l): SimLimit => {
    const span = l.kind === "fiveHour" ? FIVE_HOURS : 7 * 24 * HOUR;
    const rate = paceOf(l, pace);
    const at = resetMs(l.resetsAt);
    // A refill that has passed but was not read yet: it is full again.
    return at !== null && at <= now ? { used: 0, resetAt: null, span, rate } : { used: l.used, resetAt: at, span, rate };
  });
  return {
    ...base,
    api: false,
    money: false,
    known: true,
    limits,
    credits: money !== null && (money.left === null || money.left > 0),
  };
}

const worst = (s: Sim) => s.limits.reduce((m, l) => Math.max(m, l.used), 0);
const full = (s: Sim) => worst(s) >= 100 - 1e-6;

/** Hours until the first limit reaches `cap`. Null when no pace is known, Infinity when nothing moves. */
function hoursTo(s: Sim, cap: number): number | null {
  if (s.limits.length === 0) return Number.POSITIVE_INFINITY;
  let best: number | null = null;
  for (const l of s.limits) {
    if (l.rate === null) {
      // An unmeasured 5-hour limit, or one that is nearly there, could end this any moment.
      if (l.span === FIVE_HOURS || l.used > cap - 15) return null;
      continue;
    }
    const h = l.rate > 0 ? Math.max(0, cap - l.used) / l.rate : Number.POSITIVE_INFINITY;
    best = best === null ? h : Math.min(best, h);
  }
  return best;
}

export function forecast({ accounts, samplesOf, now, hours, auto, autoFrom = now, settings }: ForecastInput): Forecast {
  const active = accounts.find((a) => a.active);
  const end = now + hours * HOUR;
  if (!active) return { segments: [], gapAt: null, unsure: null, average: false };

  const countFable = settings.countFable ?? false;
  const pace = measurePace(active, accounts.filter((a) => a !== active), samplesOf, now);
  const sims = accounts.map((a) => toSim(a, pace, countFable, now));
  const byNumber = new Map(sims.map((s) => [s.number, s]));
  const { threshold, strategy } = settings;

  const segments: ForecastSegment[] = [];
  let unsure: Unsure = null;
  const push = (account: number | null, from: number, to: number, sure = true, credits = false) => {
    if (to <= from) return;
    const last = segments[segments.length - 1];
    if (last && last.account === account && last.sure === sure && last.credits === credits) last.to = to;
    else segments.push({ account, from, to, sure, credits });
  };

  const weekReset = (s: Sim) => s.limits.find((l) => l.span > FIVE_HOURS)?.resetAt ?? Number.POSITIVE_INFINITY;
  let lastFrom: number | null = null;

  /** The same choice the switcher makes: `pick_target` in switcher.rs, `worth_moving_to` in poller.rs. */
  const pickNext = (current: Sim): Sim | null => {
    // Dollars with no limit are never spent without asking, so they have no `limits` and are skipped.
    const plans = sims.filter((s) => s !== current && s.usable && s.known && !s.api && s.limits.length > 0 && !full(s));
    const allowed = plans.filter((s) => s.number !== lastFrom || worst(s) <= threshold - settings.hysteresisPct);
    // Moving only helps when the next one is below the line or has clearly more left, or this one is empty.
    const useful = allowed.filter(
      (s) => worst(s) < threshold || worst(current) - worst(s) >= settings.hysteresisPct || full(current) || current.api,
    );
    if (useful.length > 0) {
      if (strategy === "next-available") return useful[0] ?? null;
      return [...useful].sort((a, b) =>
        strategy === "consume-first" ? weekReset(a) - weekReset(b) || worst(a) - worst(b) : worst(a) - worst(b),
      )[0] as Sim;
    }
    if (current.api) return null;
    const spent = sims.filter((s) => !s.api && (s.usable || s === current)).every((s) => s.known && full(s));
    return spent ? (sims.find((s) => s !== current && s.api && s.usable) ?? null) : null;
  };

  let t = now;
  let lockUntil = now;
  let current = byNumber.get(active.number) as Sim;

  for (let guard = 0; t < end && guard < 300; guard++) {
    if (!current.known) {
      push(current.number, t, end, false);
      unsure ??= "noReading";
      break;
    }
    const mayMove = auto && t >= autoFrom && t >= lockUntil;
    if (mayMove && (current.api || worst(current) >= threshold - 1e-6)) {
      const to = pickNext(current);
      if (to) {
        lastFrom = current.number;
        current = to;
        lockUntil = t + settings.cooldownSeconds * 1000;
        continue;
      }
    }

    // A 5-hour limit starts counting when the account is first used.
    for (const l of current.limits) if (l.span === FIVE_HOURS && l.resetAt === null && l.used < 100) l.resetAt = t + FIVE_HOURS;

    const events = [end];
    for (const s of sims) for (const l of s.limits) if (l.resetAt !== null && l.resetAt > t) events.push(l.resetAt);
    if (auto && lockUntil > t) events.push(lockUntil);
    if (auto && autoFrom > t) events.push(autoFrom);

    const empty = full(current);
    if (!empty) {
      const toFull = hoursTo(current, 100);
      const idle = !current.money && current.limits.length > 0 && current.limits.every((l) => l.rate === null || l.rate === 0);
      if (toFull === null || idle || current.thinMoney) {
        push(current.number, t, end, false);
        unsure ??= idle && toFull !== null ? "idle" : "thin";
        break;
      }
      if (Number.isFinite(toFull)) events.push(t + toFull * HOUR);
      const toLine = auto && worst(current) < threshold - 1e-6 ? hoursTo(current, threshold) : null;
      if (toLine !== null && Number.isFinite(toLine)) events.push(t + toLine * HOUR);
    }

    // At least a second, so rounding can never stall the walk.
    const next = Math.min(end, Math.max(t + 1000, Math.min(...events.filter((e) => e > t))));
    if (empty && current.credits) {
      push(current.number, t, next, false, true);
      unsure ??= "credits";
    } else {
      push(empty ? null : current.number, t, next);
    }
    if (!empty) for (const l of current.limits) l.used = Math.min(100, l.used + (l.rate ?? 0) * ((next - t) / HOUR));
    t = next;
    for (const s of sims) {
      for (const l of s.limits) {
        if (l.resetAt === null || l.resetAt > t) continue;
        l.used = 0;
        l.resetAt = l.span === FIVE_HOURS ? null : l.resetAt + l.span;
      }
    }
  }

  return { segments, gapAt: segments.find((s) => s.account === null)?.from ?? null, unsure, average: pace.average };
}

/** The first stretch carried by anyone but the account in use, or null when it never moves. */
export function handover(f: Forecast, active: number): (ForecastSegment & { account: number }) | null {
  return f.segments.find((s): s is ForecastSegment & { account: number } => s.account !== null && s.account !== active) ?? null;
}

/** When the account in use reaches `cap` percent of this limit at its pace; null when there is no pace to go by. */
export function runsOutAt(accounts: Account[], limit: PlanLimit & { used: number }, samplesOf: ForecastInput["samplesOf"], now: number, cap = 100): number | null {
  const active = accounts.find((a) => a.active);
  if (!active) return null;
  const pace = measurePace(active, accounts.filter((a) => a !== active), samplesOf, now);
  const rate = paceOf(limit, pace);
  return rate !== null && rate > 0 ? now + (Math.max(0, cap - limit.used) / rate) * HOUR : null;
}
