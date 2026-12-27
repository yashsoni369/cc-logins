import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Account, DaemonStatus, NotchStatus, Settings, Snapshot } from "@/types";

// B5: the notch already holds the snapshot, so opening and closing it must not
// read it again. `getSnapshot` is the call that can end in a usage request, so
// it is counted here with the real `useSnapshot` and `useDaemonStatus` behind it
// (the other notch tests replace both hooks and could not see this).

const mocks = vi.hoisted(() => ({
  getSnapshot: vi.fn(),
  getDaemonStatus: vi.fn(),
  onSnapshotUpdated: vi.fn(),
  refreshSnapshot: vi.fn(),
  notchSetMode: vi.fn(),
}));

vi.mock("@/lib/useSettings", () => ({
  useSettings: () => ({
    snapshot: null,
    settings: settingsFixture,
    live: true,
    loading: false,
    error: null,
    update: vi.fn(),
    snooze: vi.fn(),
    resume: vi.fn(),
  }),
}));
vi.mock("@/lib/useTheme", () => ({ useTheme: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => true,
  getSnapshot: mocks.getSnapshot,
  onSnapshotUpdated: mocks.onSnapshotUpdated,
  getDaemonStatus: mocks.getDaemonStatus,
  onDaemonStatusUpdated: async () => () => {},
  refreshSnapshot: mocks.refreshSnapshot,
  notchReady: async () => undefined,
  notchSetMode: mocks.notchSetMode,
  getNotchStatus: async () => ({ data: notchStatus, live: true }),
  onNotchStatus: async () => () => {},
  onNotchPointer: async () => () => {},
  onNotchMenuClosed: async () => () => {},
}));

import NotchPanel, { PEEK_DELAY_MS } from "@/components/notch/NotchPanel";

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

const notchStatus: NotchStatus = {
  supported: true,
  enabled: true,
  active: true,
  reason: null,
  shape: "curved",
  offset: null,
  mode: "collapsed",
};

function account(number: number, alias: string, pct: number): Account {
  return {
    number,
    email: `${alias}@example.com`,
    alias,
    active: number === 1,
    usageStatus: "ok",
    usage: { fiveHour: { pct, resetsAt: new Date(Date.now() + 90 * 60_000).toISOString() } },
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
      accounts: [account(1, "naim", 61), account(2, "personal", 31)],
    },
  ],
};

const daemonStatus: DaemonStatus = {
  revision: 1,
  policyRevision: 1,
  phase: { kind: "monitoring" },
  updatedAt: "2026-07-28T12:00:00Z",
};

const root = () => document.querySelector(".notch") as HTMLElement;
const mode = () => root().dataset.mode;

describe("the notch and the usage snapshot (B5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    window.history.pushState({}, "", "/notch.html");
    mocks.getSnapshot.mockResolvedValue({ data: snapshot, live: true });
    mocks.getDaemonStatus.mockResolvedValue({ data: daemonStatus, live: true });
    mocks.onSnapshotUpdated.mockResolvedValue(() => {});
    mocks.notchSetMode.mockImplementation(async (next: NotchStatus["mode"]) => ({ ...notchStatus, mode: next }));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function mount() {
    const view = render(<NotchPanel />);
    await act(async () => {});
    return view;
  }

  it("reads the snapshot once at startup, however often it is opened and closed", async () => {
    await mount();
    expect(mocks.getSnapshot).toHaveBeenCalledTimes(1);

    const rings = () => root().querySelector<HTMLElement>(".ntab")!;
    fireEvent.click(rings());
    await act(async () => {});
    expect(mode()).toBe("expanded");
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(rings());
    await act(async () => {});
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerEnter(rings());
    act(() => {
      vi.advanceTimersByTime(PEEK_DELAY_MS);
    });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(root().querySelector<HTMLElement>(".ntab")!);
    await act(async () => {});

    expect(mode()).toBe("expanded");
    expect(mocks.getSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.refreshSnapshot).not.toHaveBeenCalled();
  });

  it("shows the account straight away when it opens, with no loading state in between", async () => {
    await mount();

    fireEvent.click(root().querySelector<HTMLElement>(".ntab")!);

    expect(root().querySelector(".nacc .nname")).toHaveTextContent("naim");
    expect(root()).not.toHaveTextContent("Reading your accounts");
  });

  it("reads the daemon status once too", async () => {
    await mount();

    fireEvent.click(root().querySelector<HTMLElement>(".ntab")!);
    await act(async () => {});

    expect(mocks.getDaemonStatus).toHaveBeenCalledTimes(1);
  });
});
