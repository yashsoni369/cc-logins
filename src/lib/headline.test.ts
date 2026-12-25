import { describe, expect, it } from "vitest";

import type { Forecast, ForecastSegment } from "@/lib/forecast";
import { headline, type HeadlineInput } from "@/lib/headline";
import { aboutClock } from "@/lib/words";
import type { Account } from "@/types";

const NOW = Date.parse("2026-07-20T09:00:00Z");
const HOUR = 3_600_000;

const account = (number: number, alias: string, pct: number, over: Partial<Account> = {}): Account => ({
  number,
  email: `${alias.toLowerCase()}@example.com`,
  alias,
  active: number === 1,
  usageStatus: "ok",
  usage: { fiveHour: { pct, resetsAt: new Date(NOW + 2 * HOUR).toISOString() } },
  ...over,
});
const segment = (who: number | null, from: number, to: number, over: Partial<ForecastSegment> = {}): ForecastSegment => ({
  account: who,
  from: NOW + from * HOUR,
  to: NOW + to * HOUR,
  sure: true,
  credits: false,
  ...over,
});
const look = (segments: ForecastSegment[], over: Partial<Forecast> = {}): Forecast => ({ segments, gapAt: null, unsure: null, average: false, ...over });

const alpha = account(1, "Alpha", 62);
const beta = account(2, "Beta", 8);

const say = (over: Partial<HeadlineInput> = {}) =>
  headline({
    accounts: [alpha, beta],
    forecast: look([segment(1, 0, 12)]),
    phase: { kind: "monitoring" },
    auto: true,
    countFable: false,
    offline: false,
    next: beta,
    now: NOW,
    clock: "24h",
    mode: "used",
    ...over,
  });
const labels = (over: Partial<HeadlineInput>) => say(over).actions.map((a) => a.label);

describe("Home's headline", () => {
  it("does not read high use as a switch or as empty: only the backend says so", () => {
    const { title } = say({ accounts: [account(1, "Alpha", 99), beta] });
    expect(title).toBe("You're covered for the next 12 hours");
  });

  it("names the time nothing is left and offers another account", () => {
    const gapAt = NOW + 4 * HOUR;
    const out = say({ forecast: look([segment(1, 0, 4), segment(null, 4, 12)], { gapAt }) });
    expect(out.title).toBe(`You're covered until about ${aboutClock(gapAt, "24h")}`);
    expect(out.actions[0]).toMatchObject({ do: "add" });
  });

  it("gives no time when there is too little to go on, and says why", () => {
    const thin = look([segment(1, 0, 12, { sure: false })], { unsure: "thin" });
    expect(say({ forecast: thin })).toMatchObject({ title: "You're on Alpha, 62% used", text: expect.stringContaining("too little use to say") });
    expect(say({ forecast: { ...thin, unsure: "idle" } }).text).toContain("haven't used much");
  });

  it("puts a stopped switch before everything else", () => {
    const out = say({ phase: { kind: "recoveryRequired", detail: "x" }, offline: true });
    expect(out.title).toBe("A switch stopped halfway");
    expect(out.actions).toEqual([{ do: "restart", label: "Restart now", main: true }]);
  });

  it("says when Claude can't be reached, but does not push a retry while checks are limited", () => {
    expect(say({ offline: true })).toMatchObject({ title: "Can't reach Claude right now", actions: [{ do: "retry" }] });
    expect(say({ offline: true, accounts: [{ ...alpha, checksRefused: true }, beta] }).actions).toEqual([]);
  });

  it("asks for a sign-in on the account in use, and says none is used when none is", () => {
    const out = say({ accounts: [{ ...alpha, usageStatus: "reloginrequired" }, beta] });
    expect(out).toMatchObject({ title: "Alpha is signed out", actions: [{ do: "signIn", account: 1 }] });
    expect(say({ accounts: [{ ...alpha, active: false }, beta] }).title).toBe("None of your accounts is in use");
  });

  it("offers a paused account when the rest is empty", () => {
    const out = say({
      accounts: [account(1, "Alpha", 100), account(2, "Beta", 30, { usageStatus: "disabled" })],
      forecast: look([segment(null, 0, 2), segment(1, 2, 12)]),
    });
    expect(out.text).toContain("Beta is paused but has 70% left");
    expect(out.actions).toContainEqual({ do: "use", account: 2, label: "Use Beta", main: true });
  });

  it("offers to turn auto-switch on, or to resume it", () => {
    expect(labels({ auto: false, phase: { kind: "disabled" } })).toContain("Turn on auto-switch");
    expect(labels({ phase: { kind: "paused", until: new Date(NOW + HOUR).toISOString() } })).toContain("Resume auto-switch");
  });
});
