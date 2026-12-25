import { act, fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Account, DaemonStatus, NotchStatus, Settings, Snapshot } from "@/types";

// F1: the expanded notch draws rings as in v3.1 scenario 03: 44 px in the active
// card, 26 px in place of every other row's meter and percentage. The tray
// popover shares the same content and must keep its meters, with no ring.

const mocks = vi.hoisted(() => ({
  getSnapshot: vi.fn(),
  getDaemonStatus: vi.fn(),
  notchStatus: null as unknown,
}));

const settingsFixture: Settings = {
  autoSwitchEnabled: true,
  autoSwitchPausedUntil: null,
  threshold: 85,
  cooldownSeconds: 300,
  hysteresisPct: 5,
  unhealthyTicks: 3,
  strategy: "most-headroom",
  graceSeconds: 60,
  notifyOnSwitch: true,
  notifyOnExhausted: true,
  notifyOnExpiry: true,
  startAtLogin: false,
  autoCheckUpdates: true,
  historyRetentionDays: 90,
  theme: "system",
  clockFormat: "24h",
  claudeBinaryPath: null,
  notchEnabled: true,
  notchOffset: null,
};

const settingsResult = {
  snapshot: null,
  settings: settingsFixture,
  live: true,
  loading: false,
  error: null,
  update: vi.fn(),
  snooze: vi.fn(),
  resume: vi.fn(),
};

vi.mock("@/lib/useSettings", () => ({ useSettings: () => settingsResult }));
vi.mock("@/lib/useTheme", () => ({ useTheme: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => true,
  getSnapshot: mocks.getSnapshot,
  onSnapshotUpdated: async () => () => {},
  getDaemonStatus: mocks.getDaemonStatus,
  onDaemonStatusUpdated: async () => () => {},
  refreshSnapshot: vi.fn(),
  notchReady: async () => undefined,
  notchSetMode: async (next: NotchStatus["mode"]) => ({ ...(mocks.notchStatus as NotchStatus), mode: next }),
  getNotchStatus: async () => ({ data: mocks.notchStatus, live: true }),
  onNotchStatus: async () => () => {},
  onNotchPointer: async () => () => {},
  onNotchMenuClosed: async () => () => {},
}));

import QuotaDetails from "@/components/QuotaDetails";
import NotchPanel from "@/components/notch/NotchPanel";

const reset = () => new Date(Date.now() + 90 * 60_000).toISOString();

function account(number: number, alias: string, pct: number, extra: Partial<Account> = {}): Account {
  return {
    number,
    email: `${alias}@example.com`,
    alias,
    active: number === 1,
    usageStatus: "ok",
    usage: { fiveHour: { pct, resetsAt: reset() } },
    ...extra,
  };
}

const snapshot: Snapshot = {
  schemaVersion: 1,
  activeAccountNumber: 1,
  environments: [
    {
      id: "native",
      label: "Native",
      path: "",
      kind: "native",
      status: "live",
      accounts: [
        account(1, "naim", 61),
        account(2, "personal", 31),
        account(3, "work", 82),
        account(4, "spare", 3, { usageStatus: "disabled" }),
      ],
    },
  ],
};

const daemonStatus: DaemonStatus = {
  revision: 1,
  policyRevision: 1,
  phase: { kind: "monitoring" },
  updatedAt: "2026-07-28T12:00:00Z",
};

function status(shape: NotchStatus["shape"]): NotchStatus {
  return { supported: true, enabled: true, active: true, reason: null, shape, offset: null, mode: "collapsed" };
}

const root = () => document.querySelector(".notch") as HTMLElement;
const sizeOf = (ring: Element) => (ring as HTMLElement).style.width;

async function expandedNotch(shape: NotchStatus["shape"]) {
  mocks.notchStatus = status(shape);
  render(<NotchPanel />);
  await act(async () => {});
  fireEvent.click(root().querySelector<HTMLElement>(".notch-hit")!);
  await act(async () => {});
}

describe("the expanded notch draws rings (F1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/notch.html");
    mocks.getSnapshot.mockResolvedValue({ data: snapshot, live: true });
    mocks.getDaemonStatus.mockResolvedValue({ data: daemonStatus, live: true });
  });

  it.each(["curved", "square"] as const)("puts a 44 px ring beside the active windows in the %s shell", async (shape) => {
    await expandedNotch(shape);

    expect(root().dataset.shape).toBe(shape);
    const card = root().querySelector(".pop-head .notch-hgrid")!;
    expect(card).not.toBeNull();
    const ring = card.querySelector(".usage-ring")!;
    expect(sizeOf(ring)).toBe("44px");
    expect(ring.nextElementSibling).toHaveClass("pop-win");
    expect(ring).toHaveAttribute("aria-label", expect.stringContaining("61%"));
  });

  it.each(["curved", "square"] as const)(
    "puts a 26 px ring in each other row, in place of the meter, in the %s shell",
    async (shape) => {
      await expandedNotch(shape);

      const rows = root().querySelectorAll(".pop-list .pop-item");
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        const ring = row.querySelector(".usage-ring")!;
        expect(sizeOf(ring)).toBe("26px");
        expect(row.querySelector(".pop-meter")).toBeNull();
        // After the mark and before the name, as in the mockup.
        expect(row.children[0]).toHaveClass("mark");
        expect(row.children[1]).toBe(ring);
        expect(row.children[2]).toHaveClass("alias");
      }
    },
  );

  it("keeps the full percentage reachable as the ring's label, with no % text in the row", async () => {
    await expandedNotch("curved");

    const work = root().querySelectorAll(".pop-list .pop-item")[1]!;
    expect(work.querySelector(".usage-ring")).toHaveAttribute(
      "aria-label",
      expect.stringMatching(/work.*82% of the 5-hour window used, near limit/),
    );
    expect(work.textContent).not.toMatch(/%/);
  });

  it("labels the reset with its window, as the mockup does", async () => {
    await expandedNotch("curved");

    const personal = root().querySelectorAll(".pop-list .pop-item")[0]!;
    const rst = personal.querySelector(".rst")!;
    expect(rst.querySelector(".w")).toHaveTextContent("5h");
    expect(rst.textContent).toMatch(/^5h \d/);
  });

  it("gives a held-out row a ring and no reset label", async () => {
    await expandedNotch("curved");

    const spare = root().querySelectorAll(".pop-list .pop-item")[2]!;
    expect(spare.querySelector(".usage-ring")).not.toBeNull();
    expect(spare.querySelector(".rst .w")).toBeNull();
  });
});

describe("the tray popover is unchanged by the notch's rings (F1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSnapshot.mockResolvedValue({ data: snapshot, live: true });
    mocks.getDaemonStatus.mockResolvedValue({ data: daemonStatus, live: true });
  });

  it("has no ring and no notch layout, and still draws a meter in each row", async () => {
    render(<QuotaDetails settings={settingsResult as never} />);
    await act(async () => {});

    expect(document.querySelector(".usage-ring")).toBeNull();
    expect(document.querySelector(".notch-hgrid")).toBeNull();
    expect(document.querySelector(".pop-head > .pop-win")).not.toBeNull();
    const rows = document.querySelectorAll(".pop-list .pop-item");
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.querySelector(".pop-meter")).not.toBeNull();
    expect(document.querySelector(".pop-list .pop-item .rst .w")).toBeNull();
  });
});
