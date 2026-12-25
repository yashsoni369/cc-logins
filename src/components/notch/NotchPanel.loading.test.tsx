import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IpcError } from "@/lib/api";
import type { Account, DaemonStatus, NotchStatus, Settings, Snapshot } from "@/types";

// The notch goes from "loading" to data (first launch, or a snapshot that is
// slow to arrive): in each size, and in the shell with no account. Every other
// notch test mounts with `loading: false`, so none of them could see a notch
// that stays on its loading view, drops the size the user chose, or never
// reports the new height.

const mocks = vi.hoisted(() => ({
  snap: {
    snapshot: null as unknown,
    loading: true,
    error: null as unknown,
  },
  refresh: vi.fn().mockResolvedValue(undefined),
  notchStatus: null as NotchStatus | null,
  notchReady: vi.fn(),
  notchSetMode: vi.fn(),
  notchShowMenu: vi.fn(),
  openMain: vi.fn(),
  refreshSnapshot: vi.fn(),
}));

vi.mock("@/lib/useDaemonStatus", () => ({
  useDaemonStatus: () => ({
    status: { revision: 1, policyRevision: 1, phase: { kind: "monitoring" }, updatedAt: "2026-12-04T12:00:00Z" } satisfies DaemonStatus,
    live: true,
    loading: false,
    error: null,
  }),
}));
vi.mock("@/lib/useSnapshot", () => ({
  useSnapshot: () => ({ ...mocks.snap, live: true, refresh: mocks.refresh }),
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
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide: vi.fn(), onFocusChanged: async () => () => {} }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => true,
  refreshSnapshot: mocks.refreshSnapshot,
  notchReady: mocks.notchReady,
  notchSetMode: mocks.notchSetMode,
  notchShowMenu: mocks.notchShowMenu,
  openMain: mocks.openMain,
  getNotchStatus: async () => ({ data: mocks.notchStatus, live: true }),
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

function snapshotOf(accounts: Account[]): Snapshot {
  return {
    schemaVersion: 1,
    activeAccountNumber: accounts.length ? 1 : undefined,
    environments: [{ id: "native", label: "Native", path: "", kind: "native", status: "live", accounts }],
  };
}

const FOUR = () => [account(1, "naim", 61), account(2, "personal", 31), account(3, "work", 82), account(4, "spare", 3)];

const root = () => document.querySelector(".notch") as HTMLElement;
const mode = () => root().dataset.mode;
const ringsButton = () => root().querySelector<HTMLElement>(".notch-hit");

/** The notch is as tall as what it shows: the grip, plus a row per ring, peek row and list item. */
function heightFollowsContent() {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const rows = this.classList.contains("notch") ? this.querySelectorAll(".nrow, .nprow, .pop-item").length : 0;
    const h = this.classList.contains("notch") ? 14 + 38 * rows : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: 44, bottom: h, width: 44, height: h, toJSON: () => ({}) };
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

async function mountLoading() {
  mocks.snap = { snapshot: null, loading: true, error: null };
  const view = render(<NotchPanel />);
  await act(async () => {});
  return view;
}

/** The data arrives: `snapshot` and no longer loading (or an error). */
async function dataArrives(view: ReturnType<typeof render>, next: Partial<typeof mocks.snap>) {
  mocks.snap = { snapshot: null, loading: false, error: null, ...next };
  view.rerender(<NotchPanel />);
  await act(async () => {});
}

const sizes = () => mocks.notchSetMode.mock.calls.map(([size, height]) => [size, height]);

describe("the notch going from loading to data", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    window.history.pushState({}, "", "/notch.html");
    mocks.notchStatus = {
      supported: true,
      enabled: true,
      active: true,
      reason: null,
      shape: "curved",
      offset: null,
      mode: "collapsed",
    };
    mocks.notchReady.mockResolvedValue(undefined);
    mocks.notchSetMode.mockImplementation(async (next: NotchStatus["mode"]) => ({ ...mocks.notchStatus, mode: next }));
    mocks.notchShowMenu.mockResolvedValue(undefined);
    mocks.refreshSnapshot.mockResolvedValue(undefined);
    heightFollowsContent();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("collapsed", () => {
    it("shows placeholder rings while it loads, then one ring per account, in the same size", async () => {
      const view = await mountLoading();
      expect(mode()).toBe("collapsed");
      expect(screen.getByRole("status")).toHaveTextContent("Loading");
      expect(root().querySelectorAll(".usage-ring--loading")).toHaveLength(3);

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(mode()).toBe("collapsed");
      expect(screen.queryByText("Loading")).not.toBeInTheDocument();
      expect(root().querySelectorAll(".usage-ring--loading")).toHaveLength(0);
      expect(root().querySelectorAll(".usage-ring")).toHaveLength(4);
      expect(root().querySelectorAll(".nrow.is-active .mark.on")).toHaveLength(1);
    });

    it("reports the new height once, in the same mode, and no other mode", async () => {
      const view = await mountLoading();
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", 14 + 38 * 3);

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", 14 + 38 * 4);
      expect(new Set(sizes().map(([size]) => size))).toEqual(new Set(["collapsed"]));
    });

    it("asks for no fresh reading and does not beat again because the data arrived", async () => {
      const view = await mountLoading();

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(mocks.refreshSnapshot).not.toHaveBeenCalled();
      expect(mocks.refresh).not.toHaveBeenCalled();
      expect(mocks.notchReady).toHaveBeenCalledTimes(1);
    });

    it("still opens the peek and the expanded view from the loaded rings", async () => {
      const view = await mountLoading();
      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      expect(mode()).toBe("peek");
      fireEvent.click(root().querySelector(".notch-peek")!);

      expect(mode()).toBe("expanded");
    });
  });

  describe("peek", () => {
    async function peekWhileLoading() {
      const view = await mountLoading();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      expect(mode()).toBe("peek");
      return view;
    }

    it("shows its loading line, then the accounts, and stays a peek", async () => {
      const view = await peekWhileLoading();
      expect(within(root()).getByText("Loading")).toBeInTheDocument();
      expect(within(root()).queryByText("personal")).not.toBeInTheDocument();

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(mode()).toBe("peek");
      expect(within(root()).queryByText("Loading")).not.toBeInTheDocument();
      expect(within(root()).getByText("personal")).toBeInTheDocument();
      expect(within(root()).getByText("work")).toBeInTheDocument();
    });

    it("reports the peek's new height, and folds as usual when the pointer leaves afterwards", async () => {
      const view = await peekWhileLoading();
      const loadingHeight = last(sizes())![1];

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(last(sizes())![0]).toBe("peek");
      expect(last(sizes())![1]).not.toBe(loadingHeight);
      fireEvent.pointerLeave(root());
      advance(2000);
      expect(mode()).toBe("collapsed");
    });
  });

  describe("expanded", () => {
    async function expandedWhileLoading() {
      const view = await mountLoading();
      fireEvent.click(ringsButton()!);
      expect(mode()).toBe("expanded");
      return view;
    }

    it("shows its loading line, then the account rows, and stays expanded", async () => {
      const view = await expandedWhileLoading();
      expect(within(root()).getByText("Loading")).toBeInTheDocument();

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(mode()).toBe("expanded");
      expect(within(root()).queryByText("Loading")).not.toBeInTheDocument();
      // The active account is the card above the list: the other three are its rows.
      expect(root().querySelectorAll(".pop-item")).toHaveLength(3);
      expect(root().querySelector(".pop-head")).not.toBeNull();
      expect(screen.getAllByRole("button", { name: "Collapse" })).toHaveLength(1);
    });

    it("reports the expanded height for the rows that arrived", async () => {
      const view = await expandedWhileLoading();
      const loadingHeight = last(sizes())![1];

      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      expect(last(sizes())![0]).toBe("expanded");
      expect(last(sizes())![1]).not.toBe(loadingHeight);
    });

    it("keeps focus handling: a blur after the data arrived folds it as usual", async () => {
      const view = await expandedWhileLoading();
      await dataArrives(view, { snapshot: snapshotOf(FOUR()) });

      fireEvent.blur(window);

      expect(mode()).toBe("collapsed");
    });
  });

  describe("the shell with no account", () => {
    it("goes from loading to the first-run plus, in the same size", async () => {
      const view = await mountLoading();
      expect(screen.getByRole("status")).toHaveTextContent("Loading");

      await dataArrives(view, { snapshot: snapshotOf([]) });

      expect(mode()).toBe("collapsed");
      expect(screen.queryByText("Loading")).not.toBeInTheDocument();
      expect(root().querySelector(".nring-add")).not.toBeNull();
      expect(ringsButton()).toHaveAttribute("aria-label", expect.stringMatching(/no accounts yet/i));
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", 14 + 38);
    });

    it("goes from loading to the first-run plus when the install is not configured", async () => {
      const view = await mountLoading();

      await dataArrives(view, { error: new IpcError("notConfigured") });

      expect(root().querySelector(".nring-add")).not.toBeNull();
      expect(root().querySelectorAll(".usage-ring--loading")).toHaveLength(0);
    });

    it("goes from loading to the failed ring when the first snapshot fails", async () => {
      const view = await mountLoading();

      await dataArrives(view, { error: new Error("usage service unreachable") });

      expect(ringsButton()).toHaveAttribute("aria-label", expect.stringMatching(/can't load accounts/i));
      expect(root().querySelectorAll(".usage-ring--loading")).toHaveLength(0);
    });

    it("keeps an open peek while it goes from loading to the empty shell", async () => {
      const view = await mountLoading();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);

      await dataArrives(view, { snapshot: snapshotOf([]) });

      expect(mode()).toBe("peek");
      expect(within(root()).queryByText("Loading")).not.toBeInTheDocument();
    });
  });
});

function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}
