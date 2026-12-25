import { describe, expect, it } from "vitest";

import { moveInOrder, predictTarget, weeklyPaceMark } from "@/lib/coverage";
import type { Account } from "@/types";

const NOW = Date.parse("2026-07-20T12:00:00Z");
const H = 3_600_000;

function account(number: number, patch: Partial<Account> = {}): Account {
  return {
    number,
    email: `a${number}@example.com`,
    active: false,
    usageStatus: "ok",
    usage: { fiveHour: { pct: 10 }, sevenDay: { pct: 10 } },
    ...patch,
  };
}

describe("predictTarget (mirrors switcher::pick_target)", () => {
  const fleet = [
    account(1, { active: true, usage: { fiveHour: { pct: 90 } } }),
    account(2, { usage: { fiveHour: { pct: 40 }, sevenDay: { pct: 50, resetsAt: new Date(NOW + 48 * H).toISOString() } } }),
    account(3, { usage: { fiveHour: { pct: 10 }, sevenDay: { pct: 20, resetsAt: new Date(NOW + 96 * H).toISOString() } } }),
  ];

  it("most-headroom picks the emptiest candidate", () => {
    expect(predictTarget(fleet, "most-headroom", NOW)?.number).toBe(3);
  });

  it("next-available picks the first candidate in rotation order", () => {
    expect(predictTarget(fleet, "next-available", NOW)?.number).toBe(2);
  });

  it("consume-first picks the soonest weekly reset", () => {
    expect(predictTarget(fleet, "consume-first", NOW)?.number).toBe(2);
  });

  it("never picks the active, held-out, unreadable or exhausted accounts", () => {
    const blocked = [
      account(1, { active: true }),
      account(2, { usageStatus: "disabled" }),
      account(3, { usageStatus: "stale" }),
      account(4, { usage: undefined }),
      account(5, { usage: { fiveHour: { pct: 100 } } }),
    ];
    for (const strategy of ["most-headroom", "next-available", "consume-first"] as const) {
      expect(predictTarget(blocked, strategy, NOW)).toBeNull();
    }
  });

  it("keeps the earlier slot on a headroom tie, like the backend", () => {
    const tie = [account(1, { active: true }), account(2), account(3)];
    expect(predictTarget(tie, "most-headroom", NOW)?.number).toBe(2);
  });
});

describe("moveInOrder", () => {
  const list = [account(1), account(2), account(3)];
  it("swaps with the neighbour", () => {
    expect(moveInOrder(list, 2, -1)).toEqual([2, 1, 3]);
    expect(moveInOrder(list, 2, 1)).toEqual([1, 3, 2]);
  });
  it("leaves the order alone at either end", () => {
    expect(moveInOrder(list, 1, -1)).toEqual([1, 2, 3]);
    expect(moveInOrder(list, 3, 1)).toEqual([1, 2, 3]);
  });
});

describe("weeklyPaceMark", () => {
  it("prefers the server's expectation", () => {
    expect(weeklyPaceMark({ sevenDay: { pct: 30, expectedPct: 42 } }, NOW)).toBe(42);
  });
  it("otherwise derives it from the time elapsed in the week", () => {
    const resetsAt = new Date(NOW + 3.5 * 24 * H).toISOString();
    expect(weeklyPaceMark({ sevenDay: { pct: 30, resetsAt } }, NOW)).toBeCloseTo(50);
  });
  it("is null without a weekly window", () => {
    expect(weeklyPaceMark({ fiveHour: { pct: 30 } }, NOW)).toBeNull();
  });
});

describe("API-key accounts (pay as you go)", () => {
  const api = (patch: Partial<Account> = {}): Account =>
    account(9, { kind: "apiKey", usageStatus: "payAsYouGo", usage: undefined, ...patch });
  const spent = (number: number, patch: Partial<Account> = {}) =>
    account(number, { usage: { fiveHour: { pct: 100 }, sevenDay: { pct: 40 } }, ...patch });

  it("is the auto-switch target only once every subscription is at its limit", () => {
    const fleet = [spent(1, { active: true }), spent(2), api()];
    expect(predictTarget(fleet, "most-headroom", NOW)?.number).toBe(9);
  });

  it("is never chosen while any subscription has headroom", () => {
    const fleet = [spent(1, { active: true }), account(2, { usage: { fiveHour: { pct: 97 } } }), api()];
    expect(predictTarget(fleet, "most-headroom", NOW)?.number).toBe(2);
  });

  it("is never chosen on an unknown reading, so a network blip cannot spend credit", () => {
    const fleet = [spent(1, { active: true }), account(2, { usageStatus: "unknown", usage: undefined }), api()];
    expect(predictTarget(fleet, "most-headroom", NOW)).toBeNull();
  });

  it("is skipped when held out or out of credit", () => {
    expect(predictTarget([spent(1, { active: true }), api({ usageStatus: "disabled" })], "most-headroom", NOW)).toBeNull();
    const broke = api({
      billing: {
        monthToDateUsd: 60,
        todayUsd: 0,
        last7dUsd: 0,
        daily: [],
        byModel: [],
        resetsAt: "2026-08-01T00:00:00Z",
        hasAdminKey: false,
        monthlyLimitUsd: 50,
      },
    });
    expect(predictTarget([spent(1, { active: true }), broke], "most-headroom", NOW)).toBeNull();
  });
});
