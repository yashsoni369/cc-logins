/**
 * Made-up moments for checking the notch and the tray panel in a plain
 * browser under `pnpm dev`: `notch.html?scenario=NAME&mode=peek` and
 * `popover.html?scenario=NAME`. `SCENARIOS` lists the names; 01 to 10 are the
 * first design pack's, the words are account types and moments.
 *
 * Sample mode only. `scenarioFromSearch` returns null when there is a backend,
 * so a real window can never be put into a scenario by a stray query string.
 *
 * `applyScenarioData` replaces the sample snapshot and the sample settings in
 * place: without a backend `getSnapshot` and `getSettingsSnapshot` hand those
 * objects out, so one write here reaches every view.
 */

import { DEFAULT_SETTINGS, hasBackend } from "@/lib/api";
import { mockSnapshot } from "@/lib/mock";
import type { Account, Billing, DaemonPhase, NotchMode, NotchShape, Sample, Settings, Usage } from "@/types";

export interface NotchScenario {
  id: string;
  mode: NotchMode;
  phase: DaemonPhase;
  /** No reading yet: the loading state. */
  loading: boolean;
  accounts: Account[];
  settings: Partial<Settings>;
}

/** Instants are computed when asked, never hardcoded, so countdowns stay in the future. */
const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();
const DAY = 1440;

// ── sample accounts ──────────────────────────────────────────────────────────

interface Left {
  five?: number;
  week?: number;
  fable?: number;
  fiveMin?: number;
  weekMin?: number;
}

/** `Left` is percent left; the snapshot carries percent used. */
function usage({ five, week, fable, fiveMin = 150, weekMin = 3 * DAY }: Left): Usage {
  return {
    ...(five !== undefined ? { fiveHour: { pct: 100 - five, ...(five < 100 ? { resetsAt: inMinutes(fiveMin) } : {}) } } : {}),
    ...(week !== undefined ? { sevenDay: { pct: 100 - week, resetsAt: inMinutes(weekMin) } } : {}),
    ...(fable !== undefined ? { scoped: [{ name: "Fable", pct: 100 - fable, resetsAt: inMinutes(weekMin) }] } : {}),
  };
}

function account(number: number, alias: string, left: Left, extra: Partial<Account> = {}): Account {
  return {
    number,
    email: `${alias.toLowerCase().replace(/ /g, ".")}@example.com`,
    alias,
    active: false,
    usageStatus: "ok",
    usageAgeSeconds: 4,
    usage: usage(left),
    ...extra,
  };
}

function billing(spent: number, extra: Partial<Billing> = {}): Billing {
  const today = new Date();
  const days = today.getUTCDate();
  const daily = Array.from({ length: days }, (_, i) => ({
    day: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), i + 1)).toISOString().slice(0, 10),
    usd: (spent / days) * (1 + 0.6 * Math.sin(i * 2.1)),
  }));
  return {
    source: "estimate",
    monthToDateUsd: spent,
    todayUsd: 1,
    last7dUsd: 9,
    daily,
    byModel: [],
    resetsAt: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)).toISOString(),
    hasAdminKey: false,
    ...extra,
  };
}

const nextMonth = () => billing(0).resetsAt;
const apiKey = (number: number, spent: number, extra: Partial<Billing> = {}) =>
  account(number, "Pay-as-you-go", {}, { kind: "apiKey", usageStatus: "payAsYouGo", usage: undefined, billing: billing(spent, extra) });
const active = { active: true };

const studio = (left: Left = {}, extra: Partial<Account> = {}) =>
  account(1, "Studio", { five: 39, week: 71, fable: 58, ...left }, { ...active, ...extra });
const personal = (left: Left = {}, extra: Partial<Account> = {}) =>
  account(2, "Personal", { five: 100, week: 69, weekMin: 4 * DAY, ...left }, extra);
const client = (left: Left = {}, extra: Partial<Account> = {}) =>
  account(3, "Client work", { five: 74, week: 18, fable: 14, weekMin: 2 * DAY, ...left }, extra);
const spare = (extra: Partial<Account> = {}) =>
  account(4, "Spare", { five: 100, week: 97, weekMin: 5 * DAY }, { usageStatus: "disabled", ...extra });
const team = (first: Account = studio()) => [first, personal(), client(), spare(), apiKey(5, 58, { monthlyLimitUsd: 200 })];
/** One account in use, with the usual others beside it. */
const using = (first: Account) => [{ ...first, ...active }, personal(), client()];
const enterprise = (extra: Partial<Usage>) => account(1, "Client work", {}, { usage: extra });

// ── moments ──────────────────────────────────────────────────────────────────

const make = (accounts: Account[], rest: Partial<Omit<NotchScenario, "accounts">> = {}): Omit<NotchScenario, "id"> => ({
  mode: "collapsed",
  phase: { kind: "monitoring" },
  loading: false,
  accounts,
  ...rest,
  settings: { autoSwitchEnabled: true, displayMode: "left", ...rest.settings },
});

const nearLimit = () => make(team(studio({ five: 9 })), {
  mode: "peek",
  phase: { kind: "warning", from: 1, to: 2, deadline: new Date(Date.now() + 42_000).toISOString() },
});
const allEmpty = () => make(
  [studio({ five: 0 }), personal({ five: 0, fiveMin: 75 }), client({ week: 0 }), spare(), apiKey(5, 200, { monthlyLimitUsd: 200 })],
  { phase: { kind: "exhausted", earliestReset: inMinutes(75) } },
);
const many = () => [
  ...team(),
  account(6, "Lab", { five: 70, week: 53 }),
  account(7, "Team two", { five: 9, week: 36, fiveMin: 22 }),
  account(8, "Backup", { five: 98, week: 92 }),
  account(9, "Night shift with a very long name", { five: 34, week: 60 }),
  account(10, "Builds", { five: 88, week: 80 }),
];

export const SCENARIOS: Readonly<Record<string, () => Omit<NotchScenario, "id">>> = {
  "01": () => make(team()),
  "02": () => make(team(), { mode: "peek" }),
  "03": () => make(team(), { mode: "expanded" }),
  "04": nearLimit,
  "05": allEmpty,
  "06": () => make(many()),
  "07": () =>
    make(
      [
        studio({}, { usageStatus: "stale", usageAgeSeconds: 22 * 60 }),
        personal({}, { usageStatus: "unknown", usage: undefined, usageAgeSeconds: undefined }),
        client({}, { usageStatus: "reloginrequired" }),
        spare({ usageStatus: "foreigncredential" }),
      ],
      { phase: { kind: "degraded", reason: "fetchFailed" } },
    ),
  "08": () => make([], { loading: true }),
  "09": () => make([]),
  "10": () => make(team(), { mode: "expanded", settings: { displayMode: "used" } }),
  // Account types.
  pro: () => make(using(account(1, "Personal", { five: 39, week: 69 }))),
  max: () => make(using(studio({ fable: 22 }))),
  fable: () => make(using(studio({ fable: 8 })), { settings: { countFable: true } }),
  week: () => make(using(account(1, "Lab", { week: 64, fable: 47 }))),
  credits: () =>
    make(using(studio({ five: 0, fable: 12 }, { usage: { ...usage({ five: 0, week: 31, fable: 12 }), spend: { pct: 32, used: 6.4, limit: 20, currency: "USD", resetsAt: nextMonth() } } }))),
  opencredits: () =>
    make(using(studio({}, { usage: { ...usage({ five: 0, week: 31 }), openSpend: { used: 6.4, currency: "USD", resetsAt: nextMonth() } } }))),
  limit: () => make(using(enterprise({ spend: { pct: 31, used: 62, limit: 200, currency: "USD", resetsAt: nextMonth() } }))),
  nolimit: () => make(using(enterprise({ openSpend: { used: 58.23, currency: "USD", resetsAt: nextMonth() } }))),
  key: () => make(using({ ...apiKey(5, 58.23), number: 5 })),
  keylimit: () => make(using(apiKey(5, 178, { monthlyLimitUsd: 200, source: "adminApi" }))),
  prepaid: () => make(using(apiKey(5, 58, { prepaidBalanceUsd: 100, balanceLeftUsd: 42 }))),
  none: () => make(using(studio({}, { usageStatus: "unknown", usage: undefined }))),
  unread: () => make(using(studio({}, { usage: { ...usage({ week: 71 }), unread: ["fiveHour"] } }))),
  fresh: () => make(using(studio({ five: 100, week: 100, fable: 100 }))),
  others: () =>
    make([
      studio(),
      { ...enterprise({ spend: { pct: 31, used: 62, limit: 200, currency: "USD", resetsAt: nextMonth() } }), number: 2 },
      { ...enterprise({ openSpend: { used: 58.23, currency: "USD" } }), number: 3, alias: "Company" },
      account(4, "Lab", { week: 84, fable: 47 }),
      { ...studio({}, { usage: { ...usage({ five: 0, week: 31 }), spend: { pct: 32, used: 6.4, limit: 20, currency: "USD" } } }), number: 6, alias: "Topped up", active: false },
      account(7, "New one", {}, { usageStatus: "unknown", usage: undefined }),
      apiKey(8, 58.23),
    ]),
  // Moments.
  // The week goes faster than it lasts; and a week whose pace nobody knows.
  fast: () => make(using(studio({ week: 40, weekMin: 4 * DAY }))),
  nopace: () => make(using(studio({}, { usage: { ...usage({ five: 39 }), sevenDay: { pct: 29 } } }))),
  signin: () =>
    make([
      studio({}, { loginExpiresAt: inMinutes(5.5 * DAY) }),
      personal({}, { loginExpiresAt: inMinutes(3.5 * DAY) }),
      client({}, { usageStatus: "reloginrequired" }),
      spare(),
    ]),
  signedout: () => make(using(studio({}, { usageStatus: "reloginrequired", usageAgeSeconds: 7200 }))),
  broken: () => make(team(), { phase: { kind: "recoveryRequired", detail: "The last switch did not finish." } }),
  switching: () => make(team(), { phase: { kind: "switching", from: 1, to: 2 } }),
  hold: () => make(team(), { phase: { kind: "paused", until: inMinutes(52) } }),
  cooldown: () => make(team(), { phase: { kind: "cooldown", until: inMinutes(4) } }),
  off: () => make(team(), { phase: { kind: "disabled" }, settings: { autoSwitchEnabled: false } }),
  solo: () => make([studio()]),
  noactive: () => make([personal(), client()]),
};

const MODES: readonly NotchMode[] = ["collapsed", "peek", "expanded"];

/** The scenario named by `?scenario=`, with `&mode=` on top, or null (unknown name, or a backend is present). */
export function scenarioFromSearch(search: string): NotchScenario | null {
  if (hasBackend()) return null;
  const query = new URLSearchParams(search);
  const id = (query.get("scenario") ?? "").padStart(2, "0");
  const build = SCENARIOS[id];
  if (!build) return null;
  const scenario = { id, ...build() };
  const mode = MODES.find((m) => m === query.get("mode"));
  if (query.get("show") === "used") scenario.settings.displayMode = "used";
  return mode ? { ...scenario, mode } : scenario;
}

/**
 * `?shape=square` shows the Linux shell in a browser. Without a backend only:
 * a real window takes its shape from the backend.
 */
export function sampleShapeFromSearch(search: string): NotchShape | null {
  if (hasBackend()) return null;
  return new URLSearchParams(search).get("shape") === "square" ? "square" : null;
}

/** Put the scenario's sample accounts and settings where the readers will find them. */
export function applyScenarioData(scenario: NotchScenario): void {
  const environment = mockSnapshot.environments[0];
  if (!environment) return;
  mockSnapshot.activeAccountNumber = scenario.accounts.find((a) => a.active)?.number;
  mockSnapshot.environments = [{ ...environment, accounts: scenario.accounts }];
  Object.assign(DEFAULT_SETTINGS, scenario.settings);
}

/** Sample readings that end at the sample account's own numbers. Browser only. */
export function sampleHistory(account: Account): Sample[] {
  const now = Date.now();
  const curve = (window: { pct: number; resetsAt?: string } | undefined, hours: number, at: number): number | null => {
    if (!window) return null;
    const start = (window.resetsAt ? Date.parse(window.resetsAt) : now + hours * 3_600_000) - hours * 3_600_000;
    if (at < start) return null;
    return window.pct * ((at - start) / Math.max(1, now - start)) ** 1.35;
  };
  const { fiveHour, sevenDay, scoped, spend } = account.usage ?? {};
  return Array.from({ length: 31 * 24 * 4 }, (_, i) => now - i * 900_000)
    .reverse()
    .map((at) => ({
      accountKey: "",
      timestamp: new Date(at).toISOString(),
      fiveHourPct: curve(fiveHour, 5, at),
      sevenDayPct: curve(sevenDay, 168, at),
      bindingPct: curve(spend, 30 * 24, at) ?? 0,
      scoped: (scoped ?? []).flatMap((s) => {
        const pct = curve(s, 168, at);
        return pct === null ? [] : [{ name: s.name, pct }];
      }),
    }));
}
