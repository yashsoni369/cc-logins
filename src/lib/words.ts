/** The plain words and number shapes the main window shares. */

import type { DisplayMode } from "@/lib/displayMode";
import { formatClock, type ClockFormat } from "@/lib/time";

/** "$142", "$13.60": cents only when they say something. */
export function dollars(value: number, currency = "USD"): string {
  const digits = Math.abs(value) >= 100 || Number.isInteger(value) ? 0 : 2;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** The whole number shown for a used percent, in the chosen wording. Never rounds a little left to 0. */
export function shownPct(used: number, mode: DisplayMode): number {
  const left = used >= 100 ? 0 : Math.max(1, Math.round(100 - used));
  return mode === "left" ? left : 100 - left;
}

/** Time of day alone, whatever day it falls on. */
export function clockAt(ms: number, fmt: ClockFormat): string {
  return (formatClock(new Date(ms).toISOString(), fmt, ms) ?? "").replace(/ /g, "\u00a0");
}

/** For a forecast: to the nearest 5 minutes, because it is never more exact than that. */
export const aboutClock = (ms: number, fmt: ClockFormat) => clockAt(Math.round(ms / 300_000) * 300_000, fmt);

/** The same as part of a sentence: "about 4:05 PM", "tomorrow 9:00 AM", "Monday". */
export function aboutWhen(ms: number, fmt: ClockFormat, now: number): string {
  const at = Math.round(ms / 300_000) * 300_000;
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  return at < midnight ? `about ${clockAt(at, fmt)}` : (dayOrTime(new Date(at).toISOString(), fmt, now) ?? "");
}

/** "4:40 PM" today, "tomorrow 9:00 AM", "Monday" this week, "Jan 1" after that. */
export function dayOrTime(iso: string | undefined, fmt: ClockFormat, now: number): string | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const at = new Date(ms);
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  if (ms < midnight.getTime()) return clockAt(ms, fmt);
  if (ms < midnight.getTime() + 86_400_000) return ms - now < 86_400_000 ? `tomorrow ${clockAt(ms, fmt)}` : "tomorrow";
  if (ms - now < 6.5 * 86_400_000) return new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(at);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at);
}

/** Exactly when a limit refills: "4:40 PM" today, "Dec 26, 1:30 PM" after that. Null once past. Never splits across lines. */
export function refillTime(iso: string | undefined, fmt: ClockFormat, now: number): string | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms) || ms <= now) return null;
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const time = clockAt(ms, fmt);
  if (ms < midnight.getTime()) return time;
  return `${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(ms)}, ${time}`.replace(/ /g, "\u00a0");
}

/** The day and time of an instant, exact and short: "4:30 PM" today, "Tue, 6:30 AM" within a week, "Jan 2, 1:30 PM" after. */
export function shortWhen(ms: number, fmt: ClockFormat, now: number, weekMs = 6.5 * 86_400_000): string {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const time = clockAt(ms, fmt);
  if (ms < midnight.getTime()) return time;
  const near = ms - now < weekMs;
  const day = new Intl.DateTimeFormat(undefined, near ? { weekday: "short" } : { month: "short", day: "numeric" }).format(ms);
  return `${day}, ${time}`.replace(/ /g, "\u00a0");
}

/** "resets Tue, 6:30 AM", the same words wherever a limit is shown. Null once past or unknown. */
export function resetsText(iso: string | undefined, fmt: ClockFormat, now: number): string | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) && ms > now ? `resets\u00a0${shortWhen(ms, fmt, now)}` : null;
}

/** "Dec 19", in this computer's time zone. */
export const dayName = (ms: number) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(ms);

/** A month's restart, which is a UTC date: "Jan 1". */
export function monthDay(iso: string | undefined): string | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(ms);
}

/** "2 h 20 min", "12 min", "3 days". */
export function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return days(Math.round(h / 24));
}

export const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);

/** "Just now", "22 min ago", "3 h ago". */
export function ago(seconds: number): string {
  if (seconds < 60) return "Just now";
  if (seconds < 3_600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3_600)} h ago`;
  return `${days(Math.round(seconds / 86_400))} ago`;
}

/** "Sign-in ends in 3 days", with the last two days in words. */
export function endsIn(n: number): string {
  if (n <= 0) return "ends today";
  return n === 1 ? "ends tomorrow" : `ends in ${n} days`;
}

/** The computer's own name for itself, for "Open when I sign in to …". */
export const OS_NAME = /Mac/i.test(navigator.userAgent) ? "this Mac" : /Windows/i.test(navigator.userAgent) ? "Windows" : "this computer";
export const MOD_KEY = /Mac/i.test(navigator.userAgent) ? "⌘" : "Ctrl";

/** `useNow` ticks every 30 s, so a reading can be a few seconds "in the future". */
export const ageSeconds = (iso: string | undefined, now: number): number | null => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? Math.max(0, (now - ms) / 1000) : null;
};
