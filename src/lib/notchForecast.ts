/**
 * The account in use over time: what the panel's chart draws and the sentence
 * under it. Readings come from the local history only. With too little to go
 * on there is no line and no forecast, only the reading itself.
 */

import { useEffect, useState } from "react";

import { historySamples } from "@/lib/api";
import { dayText, instantText, clockText, moneyText, type DisplayMode, type Face, type Limit } from "@/lib/notchFace";
import { refillTime } from "@/lib/words";
import { sampleHistory } from "@/lib/notchScenarios";
import { runsOutAt } from "@/lib/forecast";
import { joins, split } from "@/lib/glideData";
import { planLimits } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { stableKey, type Account, type Sample } from "@/types";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_POINTS = 60;

const windowLength = (key: Limit["key"]) => (key === "fiveHour" ? 5 * HOUR_MS : 7 * DAY_MS);

interface Reading {
  at: number;
  /** Percent left. */
  left: number;
}

/** Hours of history the account's number needs: its own window, or the month for dollars. */
function historyHours(face: Face | null): number {
  if (!face?.by) return 0;
  if (face.by.kind === "money") return face.by.money.source === "enterprise" && face.by.money.of !== null ? 31 * 24 : 0;
  return face.by.limit.key === "fiveHour" ? 24 : 7 * 24;
}

/** The stored readings of one account, re-read with each new snapshot. Never a request to Claude. */
export function useAccountHistory(account: Account | null, face: Face | null, refreshKey: unknown): Sample[] {
  const [samples, setSamples] = useState<{ number: number; data: Sample[] } | null>(null);
  const hours = historyHours(face);
  useEffect(() => {
    if (!account || hours === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const { data, live } = await historySamples(await stableKey(account), hours);
        if (!cancelled) setSamples({ number: account.number, data: live ? data : sampleHistory(account) });
      } catch {
        if (!cancelled) setSamples({ number: account.number, data: [] });
      }
    })();
    return () => {
      cancelled = true;
    };
    // `account` is rebuilt with every snapshot, which `refreshKey` stands for.
  }, [account?.number, hours, refreshKey]);
  return samples && samples.number === account?.number ? samples.data : [];
}

function readings(samples: readonly Sample[], face: Face): Reading[] {
  const by = face.by;
  if (!by) return [];
  const pctOf = (sample: Sample): number | null | undefined => {
    if (by.kind === "money") return sample.bindingPct;
    if (by.limit.key === "fiveHour") return sample.fiveHourPct;
    if (by.limit.key === "sevenDay") return sample.sevenDayPct;
    return sample.scoped.find((s) => s.name === by.limit.label)?.pct;
  };
  return samples
    .map((sample) => ({ at: Date.parse(sample.timestamp), left: 100 - (pctOf(sample) ?? Number.NaN) }))
    .filter((r) => Number.isFinite(r.at) && Number.isFinite(r.left))
    .sort((a, b) => a.at - b.at);
}

/** What the pace is worked out from: the same as Home, so both give the same time. */
export interface PaceSource {
  accounts: Account[];
  samplesOf: (account: Account) => Sample[];
}

/** When the account gets down to `floor` percent left at its recent pace. Null when that is unknown. */
export function reachesAt(account: Account, { accounts, samplesOf }: PaceSource, face: Face, floor: number, now: number): number | null {
  if (face.by?.kind !== "limit" || face.left === null) return null;
  if (face.left <= floor) return now;
  const { key, label } = face.by.limit;
  const limit = planLimits(account).find((l) => (key === "fiveHour" ? l.kind === "fiveHour" : key === "sevenDay" ? l.kind === "week" : l.name === label));
  return limit && limit.used !== null ? runsOutAt(accounts, { ...limit, used: limit.used }, samplesOf, now, 100 - floor) : null;
}

/** "Until about 3:35 PM, then Personal": how long the account in use lasts, or that nobody knows. */
export function lastsText(options: {
  account: Account;
  face: Face;
  samples: readonly Sample[];
  pace: PaceSource;
  auto: boolean;
  /** Percent left at which automatic switching moves on. */
  floor: number;
  next: string | null;
  mode: DisplayMode;
  clock: ClockFormat;
  now: number;
}): string {
  const { account, face, samples, pace, auto, floor, next, mode, clock, now } = options;
  if (!face.by) return "No usage data yet.";
  const byHand = auto ? "" : " Auto-switch is off.";
  if (face.by.kind === "money") {
    if (face.by.money.source === "credits") {
      const plan = face.limits.find((l) => l.left !== null && l.left <= 0);
      const refill = refillTime(plan?.window?.resetsAt, clock, now);
      return `Your plan is empty${refill ? ` until ${refill}` : ""}. You are paying with credits now.`;
    }
    if (face.by.money.of === null) return "No limit set, so it never runs out.";
    return `${moneyGlide(account, face, samples, clock, now)?.outlook || "Can't tell yet how long it lasts"}.`;
  }
  const left = face.left ?? 0;
  const { resetsAt } = face.by.limit.window ?? {};
  if (left <= 0) {
    const refill = refillTime(resetsAt, clock, now);
    return `Empty${refill ? ` until ${refill}` : ""}.${byHand}`;
  }
  const at = reachesAt(account, pace, face, auto ? floor : 0, now);
  if (at === null) return `${left >= 100 ? "Full" : "Can't tell yet how long it lasts"}.${byHand}`;
  const refillAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (Number.isFinite(refillAt) && at >= refillAt) return `${mode === "left" ? "Enough" : "Fine"} until it resets.${byHand}`;
  const then = auto && next ? `, then ${next}` : "";
  if (at <= now) return then ? `Almost empty. ${next} is next.` : `Almost empty.${byHand}`;
  const when = at - now > 20 * HOUR_MS ? instantText(new Date(at).toISOString(), clock, now) : clockText(at, clock, now);
  return `Until about ${when}${then}.${byHand}`;
}

export interface Glide {
  /** `[x, y]`, both 0..100: time across, amount up. Each is a measured stretch. */
  runs: Array<Array<[number, number]>>;
  /** Straight joins across time nobody measured, drawn faintly. */
  guess: Array<Array<[number, number]>>;
  now: [number, number];
  /** Where the dashed forecast ends, or null when there is none. */
  ahead: [number, number] | null;
  /** The refill's place on the axis, or null when it never refills. */
  refill: number | null;
  rising: boolean;
  /** "Empty about 4:05 PM". */
  outlook: string;
  /** "Refills 4:40 PM". */
  next: string;
}

function thin<T>(items: T[]): T[] {
  if (items.length <= MAX_POINTS) return items;
  const step = (items.length - 1) / (MAX_POINTS - 1);
  return Array.from({ length: MAX_POINTS }, (_, i) => items[Math.round(i * step)] as T);
}

/** The chart for the account in use, or null when there is no reading to draw. */
export function buildGlide(
  account: Account,
  face: Face,
  samples: readonly Sample[],
  pace: PaceSource,
  mode: DisplayMode,
  clock: ClockFormat,
  now: number,
): Glide | null {
  if (!face.by) return null;
  const glide =
    face.by.kind === "money" ? moneyGlide(account, face, samples, clock, now) : limitGlide(account, pace, face, samples, mode, clock, now);
  return glide && clearOfNumber(glide);
}

/** The big number's room: where it ends (rising) or starts (falling), and how high the line may come there. */
const NUMBER_EDGE = { rising: 63, falling: 50 };
const NUMBER_CLEAR = 48;

/** Lower the whole chart, in proportion and from its zero line, until it no longer runs through the big number. */
function clearOfNumber(glide: Glide): Glide {
  const edge = glide.rising ? NUMBER_EDGE.rising : NUMBER_EDGE.falling;
  const under = ([x]: [number, number]) => (glide.rising ? x <= edge : x >= edge);
  // The point after now is where the forecast line enters or leaves the number's room.
  const points = [...glide.guess.flat(), ...glide.runs.flat(), glide.now, ...(glide.ahead ? [glide.ahead] : [])].sort((a, b) => a[0] - b[0]);
  let highest = Math.max(0, ...points.filter(under).map(([, y]) => y));
  points.forEach((b, i) => {
    const a = points[i - 1];
    // Where the line enters the number's room between two points.
    if (a && under(a) !== under(b)) {
      highest = Math.max(highest, a[1] + ((b[1] - a[1]) * (edge - a[0])) / (b[0] - a[0]));
    }
  });
  if (highest <= NUMBER_CLEAR) return glide;
  const lower = ([x, y]: [number, number]): [number, number] => [x, (y * NUMBER_CLEAR) / highest];
  return { ...glide, runs: glide.runs.map((r) => r.map(lower)), guess: glide.guess.map((r) => r.map(lower)), now: lower(glide.now), ahead: glide.ahead && lower(glide.ahead) };
}

function limitGlide(account: Account, pace: PaceSource, face: Face, samples: readonly Sample[], mode: DisplayMode, clock: ClockFormat, now: number): Glide | null {
  if (face.by?.kind !== "limit" || face.left === null) return null;
  const { window, key } = face.by.limit;
  const length = windowLength(key);
  const parsed = window?.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const known = Number.isFinite(parsed) && parsed > now;
  const end = known ? parsed : now + length;
  const start = end - length;
  const height = (left: number) => (mode === "left" ? left : 100 - left);
  const x = (at: number) => ((at - start) / length) * 100;

  const past = thin(readings(samples, face).filter((r) => r.at >= start && r.at < now));
  // The window opens full, so that point is known even when nothing was measured since.
  const points = [...(known ? [{ at: start, left: 100 }] : []), ...past, { at: now, left: face.left }].map((r) => ({ t: r.at, h: height(r.left) }));
  const all = split(points, key === "fiveHour" ? 45 * 60_000 : 8 * HOUR_MS);
  const draw = (list: typeof points) => list.map((p): [number, number] => [x(p.t), p.h]);

  const emptyAt = reachesAt(account, pace, face, 0, now);
  const left = face.left;
  const at = clockText(emptyAt, clock, now);
  let outlook = "";
  if (left <= 0) outlook = mode === "left" ? "Empty now" : "At the limit now";
  else if (emptyAt !== null && emptyAt < end) {
    const when = key === "fiveHour" ? at : (instantText(new Date(emptyAt).toISOString(), clock, now) ?? at);
    outlook = emptyAt - now < 5 * 60_000 ? "Empty any minute" : `${mode === "left" ? "Empty" : "At the limit"} about ${when}`;
  } else if (emptyAt !== null) outlook = "Lasts until it resets";
  else if (left >= 100) outlook = "Full";

  let ahead: Glide["ahead"] = null;
  if (emptyAt !== null && left > 0) {
    const to = Math.min(emptyAt, end);
    ahead = [x(to), height(Math.max(0, left * (1 - (to - now) / Math.max(1, emptyAt - now))))];
  }
  const when = refillTime(window?.resetsAt, clock, now);
  return {
    runs: all.filter((run) => run.length > 1).map(draw),
    guess: joins(all).map(draw),
    now: [x(now), height(left)],
    ahead,
    refill: known ? 100 : null,
    rising: mode === "used",
    outlook,
    next: when ? when : known || !window ? "" : window.pct === 0 ? "Starts when you use it" : "",
  };
}

function moneyGlide(account: Account, face: Face, samples: readonly Sample[], clock: ClockFormat, now: number): Glide | null {
  if (face.by?.kind !== "money") return null;
  const { money } = face.by;
  const reset = money.resetsAt ? new Date(money.resetsAt) : null;
  const today = new Date(now);
  const end = reset && reset.getTime() > now ? reset.getTime() : Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1);
  const last = new Date(end);
  const start = Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - 1, last.getUTCDate());
  const x = (at: number) => ((at - start) / (end - start)) * 100;
  const next = money.prepaid ? "" : (refillTime(money.resetsAt, clock, now) ?? "");

  // Dollars spent after each day, from the daily figures an API key account has.
  const days = (account.billing?.daily ?? []).filter((d) => Date.parse(d.day) >= start && Date.parse(d.day) <= now);
  const spentAfter = days.map((d, i) => ({
    at: Math.min(Date.parse(d.day) + DAY_MS, now),
    usd: days.slice(i + 1).reduce((sum, later) => sum + later.usd, 0),
  }));
  const elapsed = now - start;
  const spent = money.of === null ? money.amount : money.of - money.amount;
  // A pace needs at least two days behind it.
  const perMs = !money.prepaid && elapsed > 2 * DAY_MS && spent > 0 ? spent / elapsed : null;

  if (money.of === null) {
    const total = perMs === null ? null : spent + perMs * (end - now);
    const top = Math.max(total ?? 0, spent, 1);
    const y = (usd: number) => (usd / top) * 86;
    return {
      runs: spentAfter.length ? [[[0, 0], ...spentAfter.map((d): [number, number] => [x(d.at), y(Math.max(0, spent - d.usd))])]] : [],
      guess: [],
      now: [x(now), y(spent)],
      ahead: total === null ? null : [100, y(total)],
      refill: 100,
      rising: true,
      outlook: total === null ? "" : `About ${moneyText(Math.round(total), money.currency)} by month end`,
      next,
    };
  }

  const of = money.of;
  const left = money.left ?? 0;
  const history = spentAfter.length
    ? spentAfter.map((d): [number, number] => [x(d.at), Math.min(100, ((money.amount + d.usd) / of) * 100)])
    : thin(readings(samples, face).filter((r) => r.at >= start && r.at < now)).map((r): [number, number] => [x(r.at), r.left]);
  const emptyAt = perMs === null ? null : now + money.amount / perMs;
  const to = emptyAt === null ? null : Math.min(emptyAt, end);
  const lasts = emptyAt !== null && emptyAt >= end;
  return {
    runs: history.length ? [[...(money.prepaid ? [] : [[0, 100] as [number, number]]), ...history, [x(now), left]]] : [],
    guess: [],
    now: [x(now), left],
    ahead: to === null || left <= 0 ? null : [x(to), Math.max(0, left - ((perMs ?? 0) * (to - now) * 100) / of)],
    refill: money.prepaid ? null : 100,
    rising: false,
    outlook:
      left <= 0
        ? "Nothing left"
        : emptyAt === null
          ? ""
          : lasts
            ? "Lasts the month"
            : `Runs out about ${dayText(new Date(emptyAt).toISOString()) ?? "soon"}`,
    next,
  };
}
