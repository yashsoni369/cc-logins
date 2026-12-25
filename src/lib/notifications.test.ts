import { describe, expect, it } from "vitest";

import { noticeState, quotaNotices, signInNotices, type NoticeState } from "@/lib/notifications";
import type { Account, Snapshot } from "@/types";

const all = { notifyOnSwitch: true, notifyOnExhausted: true, notifyOnExpiry: true };

function snap(accounts: Account[]): Snapshot {
  return {
    schemaVersion: 1,
    environments: [{ id: "native", label: "Native", path: "", kind: "native", status: "live", accounts }],
  };
}

const work: Account = { number: 1, email: "w@example.com", alias: "Work", active: true, usageStatus: "ok" };
const home: Account = { number: 2, email: "h@example.com", alias: "Home", active: false, usageStatus: "ok" };

function state(active: number | null, phase: NoticeState["phaseKind"], relogin: number[] = []): NoticeState {
  return { activeNumber: active, phaseKind: phase, relogin: new Set(relogin) };
}

describe("quotaNotices", () => {
  it("says nothing on the first observation", () => {
    expect(quotaNotices(null, state(1, "monitoring"), [work, home], undefined, all, "24h")).toEqual([]);
  });

  it("announces an automatic switch", () => {
    const notices = quotaNotices(state(1, "switching"), state(2, "monitoring"), [work, home], undefined, all, "24h");
    expect(notices).toHaveLength(1);
    expect(notices[0]!.title).toBe("You're on Home now");
  });

  it("does not announce a manual switch", () => {
    expect(quotaNotices(state(1, "monitoring"), state(2, "monitoring"), [work, home], undefined, all, "24h")).toEqual([]);
  });

  it("announces exhaustion once, not on every poll", () => {
    const phase = { kind: "exhausted" as const, earliestReset: null };
    expect(quotaNotices(state(1, "monitoring"), state(1, "exhausted"), [work], phase, all, "24h")).toHaveLength(1);
    expect(quotaNotices(state(1, "exhausted"), state(1, "exhausted"), [work], phase, all, "24h")).toEqual([]);
  });

  it("announces a newly rejected login once", () => {
    expect(quotaNotices(state(1, "monitoring"), state(1, "monitoring", [2]), [work, home], undefined, all, "24h")[0]!.title).toBe(
      "Home is signed out",
    );
    expect(quotaNotices(state(1, "monitoring", [2]), state(1, "monitoring", [2]), [work, home], undefined, all, "24h")).toEqual([]);
  });

  it("respects each setting", () => {
    const none = { notifyOnSwitch: false, notifyOnExhausted: false, notifyOnExpiry: false };
    expect(quotaNotices(state(1, "switching"), state(2, "exhausted", [1]), [work, home], undefined, none, "24h")).toEqual([]);
  });
});

describe("noticeState", () => {
  it("reads the active account and rejected logins from a snapshot", () => {
    const s = noticeState(snap([work, { ...home, usageStatus: "reloginrequired" }]), { kind: "monitoring" });
    expect(s.activeNumber).toBe(1);
    expect([...s.relogin]).toEqual([2]);
    expect(s.phaseKind).toBe("monitoring");
  });
});

describe("signInNotices", () => {
  const NOW = Date.parse("2026-12-01T12:00:00Z");
  const endingIn = (days: number, patch: Partial<Account> = {}): Account => ({
    ...home,
    loginExpiresAt: new Date(NOW + days * 86_400_000).toISOString(),
    ...patch,
  });

  it("reminds once in the last week and once more on the last day", () => {
    const week = signInNotices([endingIn(5)], {}, NOW);
    expect(week.notices).toHaveLength(1);
    expect(week.notices[0]!.title).toContain("Home's sign-in");
    expect(signInNotices([endingIn(5)], week.sent, NOW).notices).toEqual([]);

    const day = signInNotices([endingIn(5)], week.sent, NOW + 4.5 * 86_400_000);
    expect(day.notices).toHaveLength(1);
    expect(signInNotices([endingIn(5)], day.sent, NOW + 4.6 * 86_400_000).notices).toEqual([]);
  });

  it("says nothing about a far-off or unknown end date, or a paused account", () => {
    expect(signInNotices([endingIn(60), work], {}, NOW).notices).toEqual([]);
    expect(signInNotices([endingIn(3, { usageStatus: "disabled" })], {}, NOW).notices).toEqual([]);
  });
});
