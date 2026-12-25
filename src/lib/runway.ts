/**
 * How fast one account is using up its limit right now.
 *
 * Unknown is never zero: a missing reading means "we did not measure". Nothing
 * here reads the clock; `now` is always a parameter.
 */

import { type Sample } from "@/types";

/**
 * How far back a burn rate is measured. Long enough to survive the gaps
 * between polls, short enough that an idle morning does not flatten an active
 * afternoon — the slope is meant to answer "what is happening now".
 */
const BURN_WINDOW_SECONDS = 3 * 3_600;

export interface AccountBurn {
  /** Utilisation points consumed per hour, or null when it cannot be derived. */
  pctPerHour: number | null;
  /** Seconds until this account reaches 100%, or null when unknowable. */
  secondsToLimit: number | null;
}

/** Epoch millis, or null when the timestamp is not a usable instant. */
function parseTimestamp(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

interface Reading {
  at: number;
  pct: number;
}

/** The recent, usable readings, oldest first. Order is established, never assumed. */
function recentReadings(samples: Sample[], now: number): Reading[] {
  const earliest = now - BURN_WINDOW_SECONDS * 1_000;
  return samples
    .map((s) => ({ at: parseTimestamp(s.timestamp), pct: s.bindingPct }))
    .filter(
      (r): r is Reading =>
        r.at !== null && Number.isFinite(r.pct) && r.at <= now && r.at >= earliest,
    )
    .sort((a, b) => a.at - b.at);
}

/**
 * Points per hour since the window last refilled, for when there are too few
 * readings to measure a pace. Null too early in the window to mean anything.
 */
export function averagePace(used: number, resetsAt: string | undefined, windowMs: number, now: number): number | null {
  const reset = parseTimestamp(resetsAt);
  if (reset === null || reset <= now) return null;
  const elapsed = windowMs - (reset - now);
  return elapsed < windowMs / 14 ? null : used / (elapsed / 3_600_000);
}

/**
 * Slope of `bindingPct` across the recent window, and the runway it implies.
 *
 * Measured endpoint-to-endpoint rather than by a fitted line: a window that
 * reset mid-flight shows a fall, and a fit would smooth that into a confident
 * positive rate the account never actually sustained.
 */
export function accountBurn(samples: Sample[], now: number): AccountBurn {
  const readings = recentReadings(samples, now);
  const first = readings[0];
  const last = readings[readings.length - 1];

  // One reading is a position, not a rate.
  if (!first || !last || readings.length < 2) return { pctPerHour: null, secondsToLimit: null };

  const hours = (last.at - first.at) / 3_600_000;
  if (hours <= 0) return { pctPerHour: null, secondsToLimit: null };

  const pctPerHour = (last.pct - first.pct) / hours;
  const headroomPct = 100 - last.pct;

  // Already at the limit: nothing left to spend, whatever the slope says. That
  // is measured rather than unknown, so 0 is the honest answer here.
  if (headroomPct <= 0) {
    return { pctPerHour: pctPerHour > 0 ? pctPerHour : null, secondsToLimit: 0 };
  }

  // Flat or falling means "not burning right now". Dividing by it would claim
  // an infinite runway, so the rate is unknown — never zero.
  if (!(pctPerHour > 0)) return { pctPerHour: null, secondsToLimit: null };

  return { pctPerHour, secondsToLimit: (headroomPct / pctPerHour) * 3_600 };
}
