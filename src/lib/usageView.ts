/** What the Usage screen draws, from recorded readings. Unmeasured time stays a gap. Pure. */

import type { RangeKey } from "@/lib/dashboard";
import type { DayStat, Sample } from "@/types";

const DAY = 86_400_000;

export interface Slot {
  from: number;
  to: number;
  /** The highest reading in this slot, 0..100, or null when nothing was measured. */
  peak: number | null;
}

/** Width of one slot, so a busy week still draws as readable waves. */
const SLOT: Record<"24h" | "7d", { ms: number; count: number }> = {
  "24h": { ms: 30 * 60_000, count: 48 },
  "7d": { ms: 3 * 3_600_000, count: 56 },
};

/** A reading counts as "at the limit" from here: the numbers arrive rounded. */
export const AT_LIMIT = 99.5;

export function slotsFromSamples(
  samples: Sample[],
  range: "24h" | "7d",
  now: number,
  pick: (s: Sample) => number | null | undefined = (s) => s.bindingPct,
): Slot[] {
  const { ms, count } = SLOT[range];
  const start = now - ms * count;
  const slots: Slot[] = Array.from({ length: count }, (_, i) => ({ from: start + i * ms, to: start + (i + 1) * ms, peak: null }));
  for (const s of samples) {
    const t = Date.parse(s.timestamp);
    const slot = slots[Math.min(count - 1, Math.floor((t - start) / ms))];
    const value = pick(s);
    if (!slot || t < start || value == null || !Number.isFinite(value)) continue;
    slot.peak = Math.max(slot.peak ?? 0, Math.min(100, value));
  }
  return slots;
}

/** One slot per UTC day, for `days` days ending today. */
export function slotsFromDays(daily: DayStat[], days: number, now: number): Slot[] {
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const today = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => {
    const from = today - (days - 1 - i) * DAY;
    const stat = byDay.get(new Date(from).toISOString().slice(0, 10));
    return { from, to: from + DAY, peak: stat ? Math.min(100, stat.maxPct) : null };
  });
}

/** Days since the first recorded one, for "All". At least a week, so one day is not a wall. */
export function recordedDays(all: DayStat[][], now: number): number {
  const first = Math.min(...all.flatMap((d) => d.map((s) => Date.parse(`${s.day}T00:00:00Z`))));
  return Number.isFinite(first) ? Math.max(7, Math.ceil((now - first) / DAY)) : 7;
}

/** Points used up over the readings. The week moves with real work; accounts without one use their main limit. */
export function workFromSamples(samples: Sample[]): number {
  const sorted = [...samples].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const hasWeek = sorted.some((s) => s.sevenDayPct != null);
  const of = (s: Sample) => (hasWeek ? s.sevenDayPct : s.bindingPct);
  let work = 0;
  sorted.forEach((s, i) => {
    const before = i > 0 ? of(sorted[i - 1] as Sample) : null;
    const after = of(s);
    if (before != null && after != null) work += Math.max(0, after - before);
  });
  return work;
}

/** Daily summaries keep only each day's range, so the day's rise stands in for its work. */
export const workFromDays = (slots: Slot[], daily: DayStat[]): number => {
  const from = slots[0]?.from ?? 0;
  return daily.reduce((sum, d) => (Date.parse(`${d.day}T00:00:00Z`) >= from ? sum + Math.max(0, d.maxPct - d.minPct) : sum), 0);
};

/** Who did how much, in whole percent, or null when there is nothing to compare. */
export function topShare(work: Array<{ number: number; work: number }>): { number: number; share: number } | null {
  const total = work.reduce((t, w) => t + w.work, 0);
  if (work.length < 2 || total <= 0) return null;
  const top = [...work].sort((a, b) => b.work - a.work)[0];
  return top ? { number: top.number, share: Math.round((top.work / total) * 100) } : null;
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const WEEKDAYS_LONG = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
export const PARTS = ["Night", "Morning", "Afternoon", "Evening"];

export interface HeatCell {
  /** Share of all measured use that fell here, 0..100, or null when never measured. */
  share: number | null;
}

export interface Heat {
  /** `cells[day][part]`, Monday first, on the local clock. */
  cells: HeatCell[][];
  busiest: { day: number; part: number } | null;
  max: number;
}

/** When the use happened: how much the 5-hour limit rose in each part of each day. */
export function weekHeat(perAccount: Sample[][]): Heat {
  const rise = WEEKDAYS.map(() => PARTS.map(() => 0));
  const seen = WEEKDAYS.map(() => PARTS.map(() => false));
  for (const samples of perAccount) {
    const sorted = [...samples].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    sorted.forEach((s, i) => {
      const t = Date.parse(s.timestamp);
      const at = new Date(t);
      const day = (at.getDay() + 6) % 7;
      const part = Math.floor(at.getHours() / 6);
      const row = rise[day];
      const seenRow = seen[day];
      if (!row || !seenRow || !Number.isFinite(t)) return;
      seenRow[part] = true;
      const prev = sorted[i - 1];
      // Across a long gap nobody knows when the use happened.
      if (!prev || t - Date.parse(prev.timestamp) > 2 * 3_600_000) return;
      const delta = (s.fiveHourPct ?? s.bindingPct) - (prev.fiveHourPct ?? prev.bindingPct);
      if (delta > 0) row[part] = (row[part] ?? 0) + delta;
    });
  }
  const total = rise.flat().reduce((t, v) => t + v, 0);
  let busiest: Heat["busiest"] = null;
  let max = 0;
  const cells = rise.map((row, day) =>
    row.map((v, part): HeatCell => {
      if (!seen[day]?.[part]) return { share: null };
      const share = total > 0 ? (v / total) * 100 : 0;
      if (share > max) {
        max = share;
        busiest = { day, part };
      }
      return { share };
    }),
  );
  return { cells, busiest, max };
}

export const RANGE_TEXT: Record<RangeKey, { label: string; over: string; ago: string }> = {
  "24h": { label: "24 hours", over: "Over the last 24 hours", ago: "24 hours ago" },
  "7d": { label: "7 days", over: "Over the last 7 days", ago: "7 days ago" },
  "30d": { label: "30 days", over: "Over the last 30 days", ago: "30 days ago" },
  all: { label: "All", over: "Over everything recorded", ago: "" },
};
