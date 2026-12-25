/**
 * The ten notch scenarios of the design pack (v3, 01-10), for checking the
 * notch page in a plain browser: `notch.html?scenario=01` ... `?scenario=10`
 * under `pnpm dev`.
 *
 * Sample mode only. `scenarioFromSearch` returns null when there is a backend,
 * so a real notch window can never be put into a scenario by a stray query
 * string. The data is `mock.ts`'s sample accounts, bent into each scenario's
 * shape (and a few made-up extra accounts for the overflow scenario): no real
 * account, token or usage figure is involved.
 *
 * `applyScenarioData` replaces the sample snapshot in place. That is on
 * purpose: the expanded panel (`QuotaDetails`) reads the snapshot through
 * `getSnapshot`, which hands out `mockSnapshot` itself without a backend, so
 * one write here keeps the collapsed, peek and expanded views on the same
 * accounts.
 */

import { hasBackend } from "@/lib/api";
import { mockSnapshot } from "@/lib/mock";
import type { Account, DaemonPhase, NotchMode, NotchShape, Snapshot } from "@/types";

export interface NotchScenario {
  /** "01" ... "10". */
  id: string;
  title: string;
  mode: NotchMode;
  /** The daemon phase to show, or null to leave the (sample) default. */
  phase: DaemonPhase | null;
  /** No reading yet: the loading state. */
  loading: boolean;
  /** Which sample accounts to use. `empty` is the first-run state. */
  data: "mock" | "near" | "exhausted" | "many" | "problems" | "empty";
  /** Forces the light ("day") theme (scenario 10). */
  theme: "day" | null;
}

type Data = NotchScenario["data"];

const base = (id: string, title: string, mode: NotchMode, rest: Partial<NotchScenario> = {}): NotchScenario => ({
  id,
  title,
  mode,
  phase: null,
  loading: false,
  data: "mock",
  theme: null,
  ...rest,
});

/** Instants are computed when asked, never hardcoded, so countdowns stay in the future. */
const inMinutes = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

function scenarios(): NotchScenario[] {
  return [
    base("01", "Collapsed (at rest)", "collapsed"),
    base("02", "Hover peek", "peek"),
    base("03", "Expanded", "expanded"),
    base("04", "Limit near: auto-switch countdown", "peek", {
      data: "near",
      phase: { kind: "warning", from: 1, to: 2, deadline: new Date(Date.now() + 23_000).toISOString() },
    }),
    base("05", "All accounts at limit", "collapsed", {
      data: "exhausted",
      phase: { kind: "exhausted", earliestReset: inMinutes(72) },
    }),
    base("06", "Many accounts (overflow)", "collapsed", { data: "many" }),
    base("07", "Stale data and account problems", "peek", {
      data: "problems",
      phase: { kind: "degraded", reason: "fetchFailed" },
    }),
    base("08", "Loading (first reading)", "collapsed", { loading: true }),
    base("09", "No accounts yet", "peek", { data: "empty" }),
    base("10", "Light theme", "expanded", { data: "near", theme: "day" }),
  ];
}

/**
 * The scenario named by `?scenario=NN`, or null (no such parameter, not a known
 * id, or a backend is present).
 */
export function scenarioFromSearch(search: string): NotchScenario | null {
  if (hasBackend()) return null;
  const raw = new URLSearchParams(search).get("scenario");
  if (!raw) return null;
  const id = raw.padStart(2, "0");
  return scenarios().find((scenario) => scenario.id === id) ?? null;
}

/**
 * `?shape=square` shows the Linux shell in a browser (design add-on C1-C3).
 * Without a backend only: a real window takes its shape from the backend.
 */
export function sampleShapeFromSearch(search: string): NotchShape | null {
  if (hasBackend()) return null;
  return new URLSearchParams(search).get("shape") === "square" ? "square" : null;
}

// ── sample accounts ──────────────────────────────────────────────────────────

/** The pristine sample, kept so a second call (or HMR) starts from it. */
const SAMPLE_ENVIRONMENT = mockSnapshot.environments[0] ?? {
  id: "native-windows",
  label: "Windows",
  path: "~/.claude",
  kind: "native" as const,
  status: "live" as const,
  accounts: [],
};
const SAMPLE = {
  activeAccountNumber: mockSnapshot.activeAccountNumber,
  environments: mockSnapshot.environments,
  environment: SAMPLE_ENVIRONMENT,
};

interface Windows {
  five?: number;
  seven?: number;
  fiveResetMin?: number;
  sevenResetMin?: number;
}

function account(
  number: number,
  alias: string,
  windows: Windows,
  extra: Partial<Account> = {},
): Account {
  const { five, seven, fiveResetMin = 120, sevenResetMin = 4 * 24 * 60 } = windows;
  return {
    number,
    email: `${alias}@example.com`,
    alias,
    active: false,
    usageStatus: "ok",
    usageFetchedAt: inMinutes(-0.1),
    usageAgeSeconds: 4,
    usage: {
      ...(five !== undefined ? { fiveHour: { pct: five, resetsAt: inMinutes(fiveResetMin) } } : {}),
      ...(seven !== undefined ? { sevenDay: { pct: seven, resetsAt: inMinutes(sevenResetMin) } } : {}),
    },
    ...extra,
  };
}

function heldOut(number: number, alias: string): Account {
  return account(number, alias, { five: 0, seven: 3 }, { usageStatus: "disabled", usageAgeSeconds: 240 });
}

function environment(accounts: Account[]): Snapshot["environments"] {
  return [{ ...SAMPLE.environment, accounts }];
}

function accountsFor(data: Data): Account[] {
  switch (data) {
    case "near":
      return [
        account(1, "naim", { five: 93, seven: 19, fiveResetMin: 125, sevenResetMin: 6 * 1440 + 14 * 60 }, { active: true }),
        account(2, "personal", { five: 9, seven: 23, fiveResetMin: 220, sevenResetMin: 3 * 1440 + 21 * 60 }),
        account(3, "work", { five: 12, seven: 49, fiveResetMin: 70, sevenResetMin: 3 * 1440 + 9 * 60 }),
        heldOut(4, "spare"),
      ];
    case "exhausted":
      return [
        account(1, "naim", { five: 100, seven: 24, fiveResetMin: 125 }, { active: true }),
        account(2, "personal", { five: 96, seven: 35, fiveResetMin: 72 }),
        account(3, "work", { five: 41, seven: 100, fiveResetMin: 110, sevenResetMin: 3 * 1440 + 9 * 60 }),
        heldOut(4, "spare"),
      ];
    case "many": {
      const enterprise = account(8, "acme", {}, {});
      enterprise.usage = {
        spend: { pct: 0, used: 0, limit: 200, currency: "USD", resetsAt: inMinutes(27 * 1440 + 13 * 60) },
      };
      return [
        ...SAMPLE.environment.accounts.map((a) => ({ ...a })),
        account(5, "ci-runner", { five: 12, seven: 20 }),
        account(6, "lab", { five: 30, seven: 47 }),
        account(7, "team-2", { five: 91, seven: 64, fiveResetMin: 22 }),
        enterprise,
        account(9, "backup", { five: 2, seven: 8 }),
        account(10, "night-shift", { five: 66, seven: 40, fiveResetMin: 90 }),
      ];
    }
    case "problems":
      return [
        account(1, "naim", { five: 61, seven: 13, fiveResetMin: 244 }, {
          active: true,
          usageStatus: "stale",
          usageAgeSeconds: 14 * 60,
        }),
        account(2, "personal", {}, { usageStatus: "unknown", usage: undefined, usageAgeSeconds: undefined }),
        account(3, "work", { five: 78, seven: 82, fiveResetMin: 58 }, { usageStatus: "reloginrequired" }),
        heldOut(4, "spare"),
      ];
    case "empty":
      return [];
    case "mock":
      return SAMPLE.environment.accounts.map((a) => ({ ...a }));
  }
}

/** Put the scenario's sample accounts where `getSnapshot` will find them. */
export function applyScenarioData(scenario: NotchScenario): void {
  const accounts = accountsFor(scenario.data);
  const active = accounts.find((a) => a.active);
  mockSnapshot.activeAccountNumber = scenario.data === "empty" ? undefined : (active?.number ?? SAMPLE.activeAccountNumber);
  mockSnapshot.environments =
    scenario.data === "mock" ? SAMPLE.environments : environment(accounts);
}
