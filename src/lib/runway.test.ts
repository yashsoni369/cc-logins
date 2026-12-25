import { describe, expect, it } from "vitest";

import { accountBurn } from "@/lib/runway";
import type { Account, Sample, Usage } from "@/types";

// Pinned. Every assertion here is about a projection, and a projection anchored
// to the wall clock is one that passes today and fails at 23:59.
const NOW = Date.parse("2026-07-29T12:00:00.000Z");

/** A reading of `bindingPct` taken `minutesAgo` before NOW. */
function sample(minutesAgo: number, bindingPct: number, accountKey = "a@example.com"): Sample {
  return {
    accountKey,
    timestamp: new Date(NOW - minutesAgo * 60_000).toISOString(),
    fiveHourPct: bindingPct,
    sevenDayPct: null,
    bindingPct,
    scoped: [],
  };
}

/** Two points two hours apart, so the rate is `(to - from) / 2` points/hour. */
function series(accountKey: string, from: number, to: number): Sample[] {
  return [sample(120, from, accountKey), sample(0, to, accountKey)];
}

/** A single binding window at `pct`, so headroom is `100 - pct`. */
function usageAt(pct: number): Usage {
  return { fiveHour: { pct } };
}

/** A fresh, healthy, idle account at 40% used. Tests override the field under test. */
function account(over: Partial<Account> = {}): Account {
  return {
    number: 1,
    email: "a@example.com",
    active: false,
    usageStatus: "ok",
    usage: usageAt(40),
    usageAgeSeconds: 30,
    ...over,
  };
}

/** Accounts are keyed by email throughout this suite. */
const keyFor = (a: Account) => a.email;

/** 20% two hours ago to 40% now: 10 points/hour, 60 points of headroom, 6h left. */
const RISING = [sample(120, 20), sample(60, 30), sample(0, 40)];

describe("accountBurn", () => {
  it("derives the slope and the runway it implies from a rising series", () => {
    expect(accountBurn(RISING, NOW)).toEqual({ pctPerHour: 10, secondsToLimit: 21_600 });
  });

  it("calls a flat series unknown rather than zero", () => {
    // 0 would read as "confirmed idle" and divide into an infinite runway.
    expect(accountBurn([sample(120, 40), sample(60, 40), sample(0, 40)], NOW)).toEqual({
      pctPerHour: null,
      secondsToLimit: null,
    });
  });

  it("calls a falling series unknown", () => {
    expect(accountBurn([sample(120, 60), sample(60, 50), sample(0, 40)], NOW)).toEqual({
      pctPerHour: null,
      secondsToLimit: null,
    });
  });

  it("cannot derive a rate from one reading or none", () => {
    expect(accountBurn([sample(0, 40)], NOW)).toEqual({ pctPerHour: null, secondsToLimit: null });
    expect(accountBurn([], NOW)).toEqual({ pctPerHour: null, secondsToLimit: null });
  });

  it("cannot derive a rate across a zero time span", () => {
    expect(accountBurn([sample(60, 20), sample(60, 30)], NOW)).toEqual({
      pctPerHour: null,
      secondsToLimit: null,
    });
  });

  it("measures the recent window, so an idle morning cannot flatten it", () => {
    const idleThenBusy = [sample(480, 0), sample(300, 0), ...RISING];
    // Across the whole array the slope would be 5 points/hour; only the last
    // three hours count, so it is 10.
    expect(accountBurn(idleThenBusy, NOW)).toEqual({ pctPerHour: 10, secondsToLimit: 21_600 });
  });

  it("is unknown when only pre-window samples exist", () => {
    expect(accountBurn([sample(480, 10), sample(300, 30)], NOW)).toEqual({
      pctPerHour: null,
      secondsToLimit: null,
    });
  });

  it("does not assume the samples arrive in order", () => {
    expect(accountBurn([...RISING].reverse(), NOW)).toEqual({
      pctPerHour: 10,
      secondsToLimit: 21_600,
    });
  });

  it("reports zero seconds for an account already at the limit", () => {
    // Measured exhaustion, not an unknown — 0 is honest here.
    expect(accountBurn([sample(60, 90), sample(0, 100)], NOW)).toEqual({
      pctPerHour: 10,
      secondsToLimit: 0,
    });
  });

  it("ignores unparseable timestamps rather than treating them as now", () => {
    const broken: Sample = { ...sample(0, 40), timestamp: "whenever" };
    expect(accountBurn([sample(120, 20), broken], NOW)).toEqual({
      pctPerHour: null,
      secondsToLimit: null,
    });
  });
});
