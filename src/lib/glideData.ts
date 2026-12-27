/** Turns readings into the chart in the big panel. Only measured points are drawn as fact. Pure. */

import type { GlideData, GlidePoint } from "@/components/home/Glide";
import type { DisplayMode } from "@/lib/displayMode";
import { runsOutAt } from "@/lib/forecast";
import { leftPct, type Money, type PlanLimit, type Reading } from "@/lib/limits";
import { averagePace } from "@/lib/runway";
import type { ClockFormat } from "@/lib/time";
import { clockAt, dayName, dollars, duration, monthDay, refillTime, shownPct } from "@/lib/words";
import type { Account, DayStat, Sample } from "@/types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Breaks a line wherever nothing was measured for longer than `maxGap`. */
export function split(points: GlidePoint[], maxGap: number): GlidePoint[][] {
  const runs: GlidePoint[][] = [];
  for (const p of points) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (run && last && p.t - last.t <= maxGap) run.push(p);
    else runs.push([p]);
  }
  return runs;
}

/** The straight joins between those pieces. */
export const joins = (all: GlidePoint[][]): GlidePoint[][] =>
  all.slice(1).map((run, i) => [all[i]?.slice(-1)[0], run[0]].filter((p): p is GlidePoint => p !== undefined));

interface Input {
  accounts: Account[];
  account: Account;
  reading: Reading;
  samples: Sample[];
  /** Daily summaries for this month, for a company plan's dollars. */
  daily: DayStat[];
  samplesOf: (account: Account) => Sample[];
  now: number;
  mode: DisplayMode;
  clock: ClockFormat;
}

/** The dollars of an account that has no limits. */
export function glideData(input: Input): GlideData | null {
  return input.reading.kind === "money" ? moneyGlide(input, input.reading.money) : null;
}

export type PlanInput = Pick<Input, "accounts" | "samples" | "samplesOf" | "now" | "mode" | "clock">;

/** One limit from its last reset to its next. */
export function planGlide({ accounts, samples, samplesOf, now, mode, clock }: PlanInput, limit: PlanLimit & { used: number }): GlideData {
  const five = limit.kind === "fiveHour";
  const span = five ? 5 * HOUR : 7 * DAY;
  const reset = limit.resetsAt ? Date.parse(limit.resetsAt) : Number.NaN;
  const known = Number.isFinite(reset) && reset > now;
  const to = known ? reset : now + span;
  const from = to - span;
  const height = (used: number) => (mode === "left" ? 100 - used : used);
  const pick = (s: Sample) => (five ? s.fiveHourPct : limit.kind === "week" ? s.sevenDayPct : s.scoped.find((m) => m.name === limit.name)?.pct);

  const points = samples
    .map((s) => ({ t: Date.parse(s.timestamp), used: pick(s) }))
    .filter((p): p is { t: number; used: number } => p.used != null && p.t >= from && p.t <= now)
    .sort((a, b) => a.t - b.t)
    .map((p) => ({ t: p.t, h: height(p.used) }));
  // It was full at the last refill, by definition; and this is where it stands now.
  const all = split(
    [...(known ? [{ t: from, h: height(0) }] : []), ...points, { t: now, h: height(limit.used) }],
    five ? 45 * 60_000 : 8 * HOUR,
  );
  const runs = all.filter((run) => run.length > 1);

  const left = 100 - limit.used;
  let out = left > 0 ? runsOutAt(accounts, limit, samplesOf, now) : now;
  // Nobody works day and night: past the next hours, a week goes by its average since the last reset.
  if (!five && left > 0 && (out === null || out - now > 5 * HOUR)) {
    const usual = averagePace(limit.used, limit.resetsAt, span, now);
    // The first half day has no average yet: only a pace that ends it within a day counts.
    if (usual !== null) out = usual > 0 ? now + (left / usual) * HOUR : null;
    else if (out !== null && out - now > DAY) out = null;
  }
  const ahead: GlidePoint | null =
    out === null || left <= 0 ? null : out < to ? { t: out, h: height(100) } : { t: to, h: height(100 - left * (1 - (to - now) / (out - now))) };
  return {
    from,
    to,
    now,
    runs,
    guess: joins(all),
    current: height(limit.used),
    ahead,
    outcome: null,
    start: known ? `Started ${five ? clockAt(from, clock) : dayName(from)}` : "",
    refill: known ? refillTime(limit.resetsAt, clock, now) : null,
    wait: known ? duration(reset - now) : null,
    amount: `${shownPct(limit.used, mode)}%`,
    top: mode === "left" ? "Full" : "Limit",
    tip: (p) => {
      const used = mode === "left" ? 100 - p.h : p.h;
      return `${shownPct(used, mode)}% ${mode}\n${five ? clockAt(p.t, clock) : `${new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(p.t)} ${clockAt(p.t, clock)}`}`;
    },
  };
}

function moneyGlide({ account, daily, now, clock }: Input, money: Money): GlideData {
  const at = new Date(now);
  const from = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1);
  const reset = money.resetsAt ? Date.parse(money.resetsAt) : Number.NaN;
  const to = Number.isFinite(reset) && reset > now ? reset : Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1);
  const elapsed = (now - from) / DAY;
  const perDay = account.billing ? account.billing.last7dUsd / 7 : elapsed >= 3 ? money.spent / elapsed : null;
  const byEnd = perDay === null ? null : money.spent + perDay * ((to - now) / DAY);
  const pctLeft = leftPct({ kind: "money", money });
  const open = pctLeft === null;
  // With no limit there is nothing to be a share of, so the month's likely total sets the scale.
  const scale = Math.max(byEnd ?? 0, money.spent, 1) * 1.15;
  const height = (spent: number) => (open ? (spent / scale) * 100 : money.of ? Math.max(0, 100 - (spent / money.of) * 100) : 0);
  const current = open ? height(money.spent) : pctLeft;

  let points: GlidePoint[] = [];
  if (account.billing && !money.prepaid) {
    let sum = 0;
    points = account.billing.daily
      .map((d) => ({ t: Date.parse(`${d.day}T00:00:00Z`) + DAY, usd: d.usd }))
      .filter((d) => d.t > from)
      .map((d) => {
        sum += d.usd;
        return { t: Math.min(d.t, now), h: height(sum) };
      });
  } else if (!account.billing && !open) {
    points = daily
      .map((d) => ({ t: Date.parse(`${d.day}T00:00:00Z`) + DAY, h: 100 - d.maxPct }))
      .filter((p) => p.t > from && p.t < now);
  }
  const start = points.length > 0 ? [{ t: from, h: height(0) }] : [];
  const runs = split([...start, ...points.filter((p) => p.t < now), { t: now, h: current }], 3 * DAY).filter((r) => r.length > 1);

  let ahead: GlidePoint | null = null;
  let outcome: string | null = null;
  if (open) {
    if (byEnd !== null) {
      ahead = { t: to, h: height(byEnd) };
      outcome = `About ${dollars(Math.round(byEnd), money.currency)} by month end`;
    }
  } else if (pctLeft <= 0) outcome = "Nothing left";
  else if (perDay !== null && perDay > 0 && money.left !== null) {
    const out = now + (money.left / perDay) * DAY;
    if (out < to) {
      ahead = { t: out, h: 0 };
      outcome = `Runs out about ${monthDay(new Date(out).toISOString())}`;
    } else {
      ahead = { t: to, h: pctLeft * (1 - (to - now) / (out - now)) };
      outcome = "Lasts the month";
    }
  }
  return {
    from,
    to,
    now,
    runs,
    guess: [],
    current,
    ahead,
    outcome,
    start: dayName(from),
    refill: money.prepaid ? null : refillTime(new Date(to).toISOString(), clock, now),
    wait: null,
    amount: dollars(money.left ?? money.spent, money.currency),
    top: open ? null : "Full",
    tip: (p) =>
      `${open ? `${dollars((p.h / 100) * scale, money.currency)} spent` : `${dollars((p.h / 100) * (money.of ?? 0), money.currency)} left`}\n${monthDay(new Date(p.t - 1).toISOString())}`,
  };
}
