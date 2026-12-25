import { afterEach, describe, expect, it } from "vitest";

import {
  creditUtilisation,
  type Billing,
  bindingUtilisation,
  bindingWindow,
  displayName,
  headroom,
  isEnterprise,
  maskEmail,
  setCountFable,
  windowHeadroom,
  type Account,
  type SpendWindow,
  type Usage,
} from "./types";

function account(fields: Partial<Account>): Account {
  return { number: 1, email: "someone@example.com", active: false, usageStatus: "ok", ...fields };
}

/*
 * The popover prints a percentage and a reset time side by side and asks the
 * reader to treat them as one fact. That only holds if both come from the same
 * window, which is the invariant these cover.
 */
describe("bindingWindow", () => {
  afterEach(() => setCountFable(false));

  it("returns the highest-utilised window, not the first one", () => {
    const usage: Usage = { fiveHour: { pct: 90 }, sevenDay: { pct: 40 } };
    expect(bindingWindow(usage)?.pct).toBe(90);
  });

  it("considers per-model weekly limits, which can bind before either headline window", () => {
    const usage: Usage = {
      fiveHour: { pct: 10 },
      sevenDay: { pct: 20 },
      scoped: [{ name: "Opus", pct: 97, resetsAt: "2026-08-01T00:00:00Z" }],
    };
    expect(bindingWindow(usage)?.pct).toBe(97);
    expect(bindingWindow(usage)?.resetsAt).toBe("2026-08-01T00:00:00Z");
  });

  it("counts Fable's weekly limit only for someone who says they mostly use Fable", () => {
    const usage: Usage = {
      fiveHour: { pct: 10 },
      sevenDay: { pct: 20 },
      scoped: [{ name: "Fable", pct: 97 }],
    };
    expect(bindingWindow(usage)?.pct).toBe(20);
    expect(windowHeadroom(usage)).toBe(80);
    setCountFable(true);
    expect(bindingWindow(usage)?.pct).toBe(97);
    expect(windowHeadroom(usage)).toBe(3);
  });

  it("ignores the money cap while a plan window could not be read", () => {
    const spend: SpendWindow = { pct: 60, used: 6, limit: 10, currency: "USD" };
    expect(bindingWindow({ spend, unread: ["fiveHour"] })).toBeNull();
    expect(isEnterprise({ spend, unread: ["fiveHour"] })).toBe(false);
  });

  it("carries the reset belonging to the window it picked", () => {
    const usage: Usage = {
      fiveHour: { pct: 90, resetsAt: "2026-07-28T14:00:00Z" },
      sevenDay: { pct: 40, resetsAt: "2026-08-02T00:00:00Z" },
    };
    // Pairing 90% with the seven-day clock would describe neither window.
    expect(bindingWindow(usage)?.resetsAt).toBe("2026-07-28T14:00:00Z");
  });

  it("is null when usage is unknown, never a zeroed window", () => {
    expect(bindingWindow(undefined)).toBeNull();
    expect(bindingWindow({})).toBeNull();
  });

  it("agrees with bindingUtilisation on every shape", () => {
    const shapes: Array<Usage | undefined> = [
      undefined,
      {},
      { fiveHour: { pct: 0 } },
      { sevenDay: { pct: 100 } },
      { fiveHour: { pct: 55 }, sevenDay: { pct: 55 } },
      { fiveHour: { pct: 12 }, sevenDay: { pct: 80 }, scoped: [{ name: "Opus", pct: 34 }] },
    ];
    for (const usage of shapes) {
      expect(bindingUtilisation(usage)).toBe(bindingWindow(usage)?.pct ?? null);
    }
  });
});

/*
 * People screenshot this app, so the local part is always masked. The domain is
 * not — it is the only thing left distinguishing two accounts, and it is also
 * the part with no length bound.
 */
describe("maskEmail", () => {
  it("keeps the first character and the whole domain", () => {
    expect(maskEmail("yash@gmail.com")).toBe("y•••@gmail.com");
  });

  it("does not shorten a long domain — truncation is the layout's job, not this one's", () => {
    const long = "yash@really-long-company-domain-name-with-subdomains.co.uk";
    expect(maskEmail(long)).toBe("y•••@really-long-company-domain-name-with-subdomains.co.uk");
  });

  it("passes through a value with no @ rather than mangling it", () => {
    expect(maskEmail("not-an-email")).toBe("not-an-email");
  });

  it("passes through a leading @, where there is no local part to mask", () => {
    // indexOf is 0, so slicing would produce "@•••@…" — the guard exists for this.
    expect(maskEmail("@example.com")).toBe("@example.com");
  });

  it("survives an empty string", () => {
    expect(maskEmail("")).toBe("");
  });
});

describe("displayName", () => {
  it("prefers an alias over the email", () => {
    expect(displayName(account({ alias: "work" }))).toBe("work");
  });

  it("trims an alias", () => {
    expect(displayName(account({ alias: "  work  " }))).toBe("work");
  });

  it("falls back to the masked email when the alias is blank or whitespace", () => {
    expect(displayName(account({ alias: "   ", email: "yash@gmail.com" }))).toBe("y•••@gmail.com");
    expect(displayName(account({ alias: "", email: "yash@gmail.com" }))).toBe("y•••@gmail.com");
  });

  it("never invents a name it was not given", () => {
    // Documents current behaviour: an account with no alias and no email
    // renders blank rather than a placeholder. Worth revisiting if the backend
    // ever emits one.
    expect(displayName(account({ email: "" }))).toBe("");
  });
});

/*
 * Enterprise accounts are gated by a monthly spend cap and report no
 * rate-limit windows at all — confirmed against a live response, which
 * returned `five_hour: null`, `seven_day: null` and `limits: []`.
 */
describe("enterprise spend cap", () => {
  const spend: SpendWindow = {
    pct: 1.54,
    used: 3.08,
    limit: 200,
    currency: "USD",
    resetsAt: "2026-08-01T00:00:00Z",
  };

  it("counts the cap as a binding window, so the account is measurable at all", () => {
    // Without it the account has no binding utilisation: never switched away
    // from however much of the cap is gone, and no headroom to contribute.
    expect(bindingUtilisation({ spend })).toBe(1.54);
  });

  it("pairs the cap's percentage with the cap's own reset, not another window's", () => {
    expect(bindingWindow({ spend })?.resetsAt).toBe("2026-08-01T00:00:00Z");
  });

  it("loses to a hotter rate-limit window when both exist", () => {
    expect(bindingUtilisation({ fiveHour: { pct: 90 }, spend })).toBe(90);
  });

  it("stays out of the hourly runway calculation", () => {
    // A monthly cap divided by a rate measured over five-hour windows reports
    // a runway of weeks and buries whatever strands you this afternoon.
    expect(windowHeadroom({ spend })).toBeNull();
    expect(windowHeadroom({ fiveHour: { pct: 40 }, spend })).toBe(60);
    // It is still headroom everywhere else.
    expect(headroom({ spend })).toBeCloseTo(98.46);
  });

  it("identifies enterprise by the absence of windows, not by having a cap", () => {
    // A consumer plan with pay-as-you-go overage reports a cap too. What it
    // also has is windows.
    expect(isEnterprise({ spend })).toBe(true);
    expect(isEnterprise({ spend, fiveHour: { pct: 10 } })).toBe(false);
    expect(isEnterprise({ spend, sevenDay: { pct: 10 } })).toBe(false);
    expect(isEnterprise({ spend, scoped: [{ name: "Opus", pct: 5 }] })).toBe(false);
    expect(isEnterprise({ fiveHour: { pct: 10 } })).toBe(false);
    expect(isEnterprise(undefined)).toBe(false);
  });
});

describe("API-key account money helpers", () => {
  const billing = (patch: Partial<Billing> = {}): Billing => ({
    monthToDateUsd: 14.41,
    todayUsd: 1,
    last7dUsd: 5,
    daily: [],
    byModel: [],
    resetsAt: "2026-11-01T00:00:00Z",
    hasAdminKey: true,
    source: "adminApi",
    ...patch,
  });
  const api = (b?: Billing): Account => ({
    number: 4,
    email: "api-key-4@token.local",
    active: false,
    usageStatus: "payAsYouGo",
    kind: "apiKey",
    billing: b,
  });

  it("measures the further-along of the monthly limit and the balance", () => {
    expect(creditUtilisation(api(billing()))).toBeNull();
    expect(creditUtilisation(api(billing({ monthlyLimitUsd: 50, monthToDateUsd: 25 })))).toBe(50);
    expect(
      creditUtilisation(
        api(billing({ monthlyLimitUsd: 100, monthToDateUsd: 10, prepaidBalanceUsd: 200, balanceLeftUsd: 50 })),
      ),
    ).toBe(75);
    expect(creditUtilisation(api(billing({ monthlyLimitUsd: 10, monthToDateUsd: 30 })))).toBe(100);
  });
});
