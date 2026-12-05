import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NotchPointer } from "@/lib/api";
import type { Account, DaemonStatus, NotchStatus, Settings, Snapshot } from "@/types";

// Round 1 of the review: what the notch window does about readiness, the grip,
// the native pointer and menu events, the clock, and its head.

const mocks = vi.hoisted(() => ({
  status: null as DaemonStatus | null,
  snapshot: null as Snapshot | null,
  notchStatus: null as NotchStatus | null,
  pointer: null as null | ((pointer: NotchPointer) => void),
  menuClosed: null as null | (() => void),
  switchAccount: vi.fn().mockResolvedValue(undefined),
  refresh: vi.fn().mockResolvedValue(undefined),
  snooze: vi.fn().mockResolvedValue(undefined),
  resume: vi.fn().mockResolvedValue(undefined),
  update: vi.fn().mockResolvedValue(undefined),
  notchReady: vi.fn(),
  notchSetMode: vi.fn(),
  notchShowMenu: vi.fn(),
  notchDragStart: vi.fn(),
  notchDragMove: vi.fn(),
  notchDragEnd: vi.fn(),
  openMain: vi.fn(),
}));

vi.mock("@/lib/useDaemonStatus", () => ({
  useDaemonStatus: () => ({ status: mocks.status, live: true, loading: false, error: null }),
}));
vi.mock("@/lib/useSnapshot", () => ({
  useSnapshot: () => ({
    snapshot: mocks.snapshot,
    live: true,
    loading: false,
    error: null,
    refresh: mocks.refresh,
  }),
}));
vi.mock("@/lib/useSettings", () => ({
  useSettings: () => ({
    snapshot: null,
    settings: settingsFixture,
    live: true,
    loading: false,
    error: null,
    update: mocks.update,
    snooze: mocks.snooze,
    resume: mocks.resume,
  }),
}));
vi.mock("@/lib/useTheme", () => ({ useTheme: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide: vi.fn(), onFocusChanged: async () => () => {} }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => true,
  switchAccount: mocks.switchAccount,
  notchReady: mocks.notchReady,
  notchSetMode: mocks.notchSetMode,
  notchShowMenu: mocks.notchShowMenu,
  notchDragStart: mocks.notchDragStart,
  notchDragMove: mocks.notchDragMove,
  notchDragEnd: mocks.notchDragEnd,
  openMain: mocks.openMain,
  getNotchStatus: async () => ({ data: mocks.notchStatus, live: true }),
  onNotchStatus: async () => () => {},
  onNotchPointer: async (handler: (pointer: NotchPointer) => void) => {
    mocks.pointer = handler;
    return () => {};
  },
  onNotchMenuClosed: async (handler: () => void) => {
    mocks.menuClosed = handler;
    return () => {};
  },
}));

import NotchPanel, {
  COLLAPSE_DELAY_MS,
  NOTCH_HEARTBEAT_MS,
  NOTCH_MIN_HEIGHT,
  PEEK_DELAY_MS,
} from "@/components/notch/NotchPanel";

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

function account(number: number, alias: string, pct: number, resetsInMinutes = 90): Account {
  return {
    number,
    email: `${alias}@example.com`,
    alias,
    active: number === 1,
    usageStatus: "ok",
    usage: { fiveHour: { pct, resetsAt: new Date(Date.now() + resetsInMinutes * 60_000).toISOString() } },
  };
}

function snapshotOf(accounts: Account[]): Snapshot {
  return {
    schemaVersion: 1,
    activeAccountNumber: 1,
    environments: [{ id: "native", label: "Native", path: "", kind: "native", status: "live", accounts }],
  };
}

const THREE = () => [account(1, "naim", 61), account(2, "personal", 31), account(3, "work", 82)];

function daemon(phase: DaemonStatus["phase"], revision = 1): DaemonStatus {
  return { revision, policyRevision: revision, phase, updatedAt: "2026-07-28T12:00:00Z" };
}

/** The newest item: `Array.prototype.at` is newer than this project's TS target. */
function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}

const root = () => document.querySelector(".notch") as HTMLElement;
const mode = () => root().dataset.mode;
const ringsButton = () => root().querySelector<HTMLElement>(".notch-hit");
const grip = () => screen.getByRole("slider", { name: "Notch position" });

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

async function mount() {
  const view = render(<NotchPanel />);
  await act(async () => {});
  return view;
}

const warning = () =>
  daemon({ kind: "warning", from: 1, to: 2, deadline: new Date(Date.now() + 23_000).toISOString() });

describe("NotchPanel after review round 1", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    window.history.pushState({}, "", "/notch.html");
    mocks.pointer = null;
    mocks.menuClosed = null;
    mocks.status = daemon({ kind: "monitoring" });
    mocks.snapshot = snapshotOf(THREE());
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
    mocks.notchDragStart.mockResolvedValue(undefined);
    mocks.notchDragMove.mockResolvedValue(0.5);
    mocks.notchDragEnd.mockResolvedValue(mocks.notchStatus);
    mocks.openMain.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("telling the backend it is ready (B1)", () => {
    it("says so once the UI is up, and only once however it changes afterwards", async () => {
      await mount();
      expect(mocks.notchReady).toHaveBeenCalledTimes(1);

      fireEvent.click(ringsButton()!);
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);

      expect(mocks.notchReady).toHaveBeenCalledTimes(1);
    });

    it("does not break when the backend refuses", async () => {
      mocks.notchReady.mockRejectedValue(new Error("no"));

      await mount();

      expect(mode()).toBe("collapsed");
    });
  });

  describe("the heartbeat (C1b)", () => {
    it("beats every 10 seconds for as long as the notch is mounted", async () => {
      expect(NOTCH_HEARTBEAT_MS).toBe(10_000);
      await mount();
      expect(mocks.notchReady).toHaveBeenCalledTimes(1);

      advance(NOTCH_HEARTBEAT_MS - 1);
      expect(mocks.notchReady).toHaveBeenCalledTimes(1);
      advance(1);
      expect(mocks.notchReady).toHaveBeenCalledTimes(2);

      advance(NOTCH_HEARTBEAT_MS * 5);
      expect(mocks.notchReady).toHaveBeenCalledTimes(7);
    });

    it("keeps beating whatever the notch is doing", async () => {
      await mount();

      fireEvent.click(ringsButton()!);
      advance(NOTCH_HEARTBEAT_MS);
      fireEvent.keyDown(window, { key: "Escape" });
      advance(NOTCH_HEARTBEAT_MS);

      expect(mocks.notchReady).toHaveBeenCalledTimes(3);
    });

    it("stops when the notch unmounts", async () => {
      const view = await mount();
      advance(NOTCH_HEARTBEAT_MS);
      expect(mocks.notchReady).toHaveBeenCalledTimes(2);

      view.unmount();
      advance(NOTCH_HEARTBEAT_MS * 10);

      expect(mocks.notchReady).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps beating after the backend refuses a beat", async () => {
      mocks.notchReady.mockRejectedValue(new Error("no"));
      await mount();

      advance(NOTCH_HEARTBEAT_MS * 2);

      expect(mocks.notchReady).toHaveBeenCalledTimes(3);
      expect(mode()).toBe("collapsed");
    });
  });

  describe("a resize during a drag (M2)", () => {
    /** The notch is as tall as the test says, so a content change can be told apart. */
    function notchHeight(height: { value: number }) {
      return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const h = this.classList.contains("notch") ? height.value : 0;
        return { x: 0, y: 0, top: 0, left: 0, right: 44, bottom: h, width: 44, height: h, toJSON: () => ({}) };
      });
    }

    it("keeps its size while the grip is held, then takes the auto-peek once the drag has ended", async () => {
      const { rerender } = await mount();
      mocks.notchSetMode.mockClear();

      fireEvent.pointerDown(grip(), { button: 0, pointerId: 1 });
      mocks.status = warning();
      rerender(<NotchPanel />);

      expect(mode()).toBe("collapsed");
      expect(mocks.notchSetMode).not.toHaveBeenCalled();

      fireEvent.pointerUp(grip(), { pointerId: 1 });
      await act(async () => {});

      expect(mode()).toBe("peek");
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("peek", expect.any(Number));
      // The backend ended the drag, and only then was the new size asked for.
      expect(mocks.notchDragEnd.mock.invocationCallOrder[0]).toBeLessThan(
        last(mocks.notchSetMode.mock.invocationCallOrder)!,
      );
    });

    it("holds a height change in the same mode and sends it after the drag", async () => {
      const height = { value: 200 };
      notchHeight(height);
      const { rerender } = await mount();
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", 200);
      mocks.notchSetMode.mockClear();

      fireEvent.pointerDown(grip(), { button: 0, pointerId: 1 });
      height.value = 260;
      mocks.snapshot = snapshotOf([...THREE(), account(4, "extra", 5)]);
      rerender(<NotchPanel />);
      expect(mocks.notchSetMode).not.toHaveBeenCalled();

      fireEvent.pointerUp(grip(), { pointerId: 1 });
      await act(async () => {});

      expect(mocks.notchSetMode).toHaveBeenCalledTimes(1);
      expect(mocks.notchSetMode).toHaveBeenCalledWith("collapsed", 260);
    });

    it("sends only the last of several requests made during the drag", async () => {
      const { rerender } = await mount();
      mocks.notchSetMode.mockClear();

      fireEvent.pointerDown(grip(), { button: 0, pointerId: 1 });
      mocks.status = warning();
      rerender(<NotchPanel />);
      // The warning is called off before the drag ends: there is nothing left to open.
      mocks.status = daemon({ kind: "monitoring" }, 2);
      rerender(<NotchPanel />);
      fireEvent.pointerUp(grip(), { pointerId: 1 });
      await act(async () => {});

      expect(mode()).toBe("collapsed");
      expect(mocks.notchSetMode).not.toHaveBeenCalledWith("peek", expect.anything());
    });

    it("resizes freely when no drag is going on", async () => {
      await mount();
      mocks.notchSetMode.mockClear();

      fireEvent.click(ringsButton()!);

      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("expanded", expect.any(Number));
    });
  });

  describe("a second drag before the first one's end is answered (M2)", () => {
    it("keeps the layout held until the second drag is over", async () => {
      const ends: Array<(status: NotchStatus) => void> = [];
      mocks.notchDragEnd.mockImplementation(() => new Promise((resolve) => ends.push(resolve)));
      const { rerender } = await mount();
      mocks.notchSetMode.mockClear();

      fireEvent.pointerDown(grip(), { button: 0, pointerId: 1 });
      fireEvent.pointerUp(grip(), { pointerId: 1 });
      await act(async () => {});
      fireEvent.pointerDown(grip(), { button: 0, pointerId: 2 });
      await act(async () => {});
      mocks.status = warning();
      rerender(<NotchPanel />);

      // The first end is answered in the middle of the second drag.
      await act(async () => ends[0]?.(mocks.notchStatus!));
      expect(mode()).toBe("collapsed");
      expect(mocks.notchSetMode).not.toHaveBeenCalled();

      fireEvent.pointerUp(grip(), { pointerId: 2 });
      await act(async () => {});
      await act(async () => ends[1]?.(mocks.notchStatus!));

      expect(mode()).toBe("peek");
    });
  });

  describe("the native pointer (M4)", () => {
    it("does not peek while the native pointer is over the grip", async () => {
      await mount();

      act(() => mocks.pointer?.({ inside: true, overGrip: true }));
      advance(1000);

      expect(mode()).toBe("collapsed");
    });

    it("peeks after 120 ms when it is inside but not over the grip", async () => {
      await mount();

      act(() => mocks.pointer?.({ inside: true, overGrip: false }));
      advance(PEEK_DELAY_MS - 1);
      expect(mode()).toBe("collapsed");
      advance(1);
      expect(mode()).toBe("peek");
    });

    it("drops a pending peek when the pointer slides down onto the grip", async () => {
      await mount();

      act(() => mocks.pointer?.({ inside: true, overGrip: false }));
      advance(60);
      act(() => mocks.pointer?.({ inside: true, overGrip: true }));
      advance(1000);

      expect(mode()).toBe("collapsed");
    });

    it("folds the peek when the pointer leaves", async () => {
      await mount();
      act(() => mocks.pointer?.({ inside: true, overGrip: false }));
      advance(PEEK_DELAY_MS);
      expect(mode()).toBe("peek");

      act(() => mocks.pointer?.({ inside: false, overGrip: false }));
      advance(COLLAPSE_DELAY_MS);

      expect(mode()).toBe("collapsed");
    });
  });

  describe("reset times in the peek (M5)", () => {
    it("counts from now, not from launch, when the first peek opens long after", async () => {
      // Resets 90 minutes after launch.
      await mount();

      advance(30 * 60_000);
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);

      expect(mode()).toBe("peek");
      // 30 minutes have gone: an hour less a moment is left, not the 1h 29m it said at launch.
      expect(within(root()).getAllByText("59m").length).toBeGreaterThan(0);
      expect(within(root()).queryByText("1h 29m")).not.toBeInTheDocument();
    });

    it("keeps counting down while the peek stays open, once a minute", async () => {
      await mount();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      expect(within(root()).getAllByText("1h 29m").length).toBeGreaterThan(0);

      advance(2 * 60_000);

      expect(within(root()).getAllByText("1h 27m").length).toBeGreaterThan(0);
    });

    it("reads the clock again at the next peek", async () => {
      await mount();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      fireEvent.pointerLeave(root());
      advance(COLLAPSE_DELAY_MS);
      expect(mode()).toBe("collapsed");

      advance(20 * 60_000);
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);

      expect(within(root()).getAllByText("1h 9m").length).toBeGreaterThan(0);
    });

    it("runs no timer while the notch is collapsed and nothing is counting down", async () => {
      await mount();
      const before = vi.getTimerCount();

      advance(10 * 60_000);

      expect(vi.getTimerCount()).toBe(before);
    });
  });

  describe("the ⋯ button's menu (M6)", () => {
    function moreButtonAt(rect: { left: number; bottom: number }) {
      const real = HTMLElement.prototype.getBoundingClientRect;
      return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("aria-haspopup") === "menu") {
          return { x: rect.left, y: rect.bottom - 24, top: rect.bottom - 24, left: rect.left, right: rect.left + 24, bottom: rect.bottom, width: 24, height: 24, toJSON: () => ({}) };
        }
        return real.call(this);
      });
    }

    it("opens the menu from the button's bottom-left corner, wherever the pointer is", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      moreButtonAt({ left: 300, bottom: 52 });

      fireEvent.click(screen.getByRole("button", { name: /^More/ }));

      expect(mocks.notchShowMenu).toHaveBeenLastCalledWith(300, 52);
    });

    it("lets go of the hold when the menu closes, and folds an expanded notch that lost focus meanwhile", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: /^More/ }));
      fireEvent.blur(window);
      expect(mode()).toBe("expanded");

      act(() => mocks.menuClosed?.());

      expect(mode()).toBe("collapsed");
    });

    it("keeps an expanded notch open when the menu closes and focus never left", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: /^More/ }));

      act(() => mocks.menuClosed?.());
      expect(mode()).toBe("expanded");

      // The hold is over: a blur now folds it like any other.
      fireEvent.blur(window);
      expect(mode()).toBe("collapsed");
    });

    it("folds a peek the pointer left for the menu, once the menu closes", async () => {
      await mount();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      fireEvent.contextMenu(root().querySelector(".notch-peek")!, { clientX: 5, clientY: 5 });
      fireEvent.pointerLeave(root());
      advance(2000);
      expect(mode()).toBe("peek");

      act(() => mocks.menuClosed?.());
      advance(COLLAPSE_DELAY_MS);

      expect(mode()).toBe("collapsed");
    });

    it("leaves a peek the pointer is still on, when the menu closes", async () => {
      await mount();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      fireEvent.contextMenu(root().querySelector(".notch-peek")!, { clientX: 5, clientY: 5 });

      act(() => mocks.menuClosed?.());
      advance(2000);

      expect(mode()).toBe("peek");
    });

    it("does nothing when the menu closes and no menu was held", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      act(() => mocks.menuClosed?.());

      expect(mode()).toBe("expanded");
    });
  });

  describe("a menu that fails to open (M6)", () => {
    /** The next `notchShowMenu` call stays pending until the test settles it. */
    function pendingMenu() {
      let reject: (reason: Error) => void = () => {};
      mocks.notchShowMenu.mockImplementationOnce(() => new Promise((_resolve, fail) => (reject = fail)));
      return { fail: () => reject(new Error("no window")) };
    }

    it("folds a peek the pointer left, when the request is rejected afterwards", async () => {
      const menu = pendingMenu();
      await mount();
      fireEvent.pointerEnter(ringsButton()!);
      advance(PEEK_DELAY_MS);
      fireEvent.contextMenu(root().querySelector(".notch-peek")!, { clientX: 5, clientY: 5 });
      fireEvent.pointerLeave(root());
      advance(2000);
      expect(mode()).toBe("peek");

      await act(async () => menu.fail());
      advance(COLLAPSE_DELAY_MS);

      expect(mode()).toBe("collapsed");
    });

    it("folds an expanded notch that lost focus while the request was out", async () => {
      const menu = pendingMenu();
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: /^More/ }));
      fireEvent.blur(window);
      expect(mode()).toBe("expanded");

      await act(async () => menu.fail());

      expect(mode()).toBe("collapsed");
      expect(screen.queryByRole("button", { name: /^More/, expanded: true })).toBeNull();
    });

    it("leaves a notch alone that nothing moved away from", async () => {
      const menu = pendingMenu();
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: /^More/ }));

      await act(async () => menu.fail());

      expect(mode()).toBe("expanded");
    });

    it("forgets a blur that happened during an earlier menu", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: /^More/ }));
      fireEvent.blur(window); // ignored while the first menu is held, but remembered
      fireEvent.pointerDown(root()); // ends the first hold without a close event

      fireEvent.click(screen.getByRole("button", { name: /^More/ }));
      act(() => mocks.menuClosed?.());

      // The blur belonged to the first menu: this one closed with focus in place.
      expect(mode()).toBe("expanded");
    });

    it("does not let an old rejection end a newer menu's hold", async () => {
      const first = pendingMenu();
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: /^More/ }));
      fireEvent.pointerDown(root());
      fireEvent.click(screen.getByRole("button", { name: /^More/ })); // a second menu, held

      await act(async () => first.fail());
      fireEvent.blur(window);

      // The second menu still holds, so this blur is owed, not acted on.
      expect(mode()).toBe("expanded");
    });
  });

  describe("the notch's size while the native menu is open (M6)", () => {
    it("does not open the peek that a hover was about to open", async () => {
      await mount();
      fireEvent.pointerEnter(ringsButton()!);
      fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });

      advance(PEEK_DELAY_MS * 3);

      expect(mode()).toBe("collapsed");
      expect(mocks.notchSetMode).not.toHaveBeenCalledWith("peek", expect.anything());
    });

    it("keeps the size when a switch is armed meanwhile, and takes the auto-peek once the menu closes", async () => {
      const { rerender } = await mount();
      mocks.notchSetMode.mockClear();
      fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });

      mocks.status = warning();
      rerender(<NotchPanel />);

      expect(mode()).toBe("collapsed");
      expect(mocks.notchSetMode).not.toHaveBeenCalled();

      act(() => mocks.menuClosed?.());

      expect(mode()).toBe("peek");
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("peek", expect.any(Number));
    });

    it("drops a deferred peek when the warning is over before the menu closes", async () => {
      const { rerender } = await mount();
      fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
      mocks.status = warning();
      rerender(<NotchPanel />);
      mocks.status = daemon({ kind: "monitoring" }, 2);
      rerender(<NotchPanel />);

      act(() => mocks.menuClosed?.());

      expect(mode()).toBe("collapsed");
    });

    it("lets a click through that ends the hold, and the size with it", async () => {
      await mount();
      fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });

      fireEvent.pointerDown(root());
      fireEvent.click(ringsButton()!);

      expect(mode()).toBe("expanded");
    });
  });

  describe("a short work area (M3)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("caps the collapsed notch at the work area, with the grip after the rings", async () => {
      vi.spyOn(window.screen, "availHeight", "get").mockReturnValue(240);
      mocks.snapshot = snapshotOf(Array.from({ length: 5 }, (_, i) => account(i + 1, `acct${i + 1}`, 10)));

      await mount();

      expect(root().style.getPropertyValue("--notch-max-h")).toBe("224px");
      const shell = root().querySelector(".notch-shell")!;
      const children = Array.from(shell.children);
      expect(children[0]).toBe(ringsButton());
      expect(children[children.length - 1]).toBe(grip());
      expect(within(root()).queryByText(/^\+\d/)).toBeNull();
    });
  });

  describe("the expanded head (M8)", () => {
    it("carries the active account's name and marker in the same row as the buttons", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      const who = root().querySelector(".pop-head .who") as HTMLElement;
      expect(within(who).getByText("naim")).toBeInTheDocument();
      expect(within(who).getByText("active")).toBeInTheDocument();
      expect(who.querySelector(".mark.on")).not.toBeNull();
      expect(within(who).getByRole("button", { name: "Open the main window" })).toBeInTheDocument();
      expect(within(who).getByRole("button", { name: /^More/ })).toBeInTheDocument();
      expect(within(who).getByRole("button", { name: "Collapse" })).toBeInTheDocument();
    });

    it("has exactly one set of head buttons and no separate app-name bar while an account is active", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      expect(screen.getAllByRole("button", { name: "Collapse" })).toHaveLength(1);
      expect(within(root()).queryByText("CC Logins")).not.toBeInTheDocument();
    });

    it("keeps the app name and the buttons when there is no account to name", async () => {
      mocks.snapshot = null;
      await mount();
      fireEvent.click(ringsButton()!);

      expect(within(root()).getByText("CC Logins")).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "Collapse" })).toHaveLength(1);
      expect(within(root()).getByText("Can't load accounts.")).toBeInTheDocument();
    });

    it("keeps the head first in the tab order, before the account rows", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      const focusable = Array.from(root().querySelectorAll<HTMLElement>("button:not(:disabled)"));
      const names = focusable.map((el) => el.getAttribute("aria-label") ?? el.textContent ?? "");
      const collapse = names.indexOf("Collapse");
      const firstRow = focusable.findIndex((el) => el.classList.contains("pop-item"));

      expect(collapse).toBeGreaterThanOrEqual(0);
      expect(collapse).toBeLessThan(firstRow);
    });
  });

  describe("fix round 4 (R3, R4, R5)", () => {
    /** The notch is as tall as the test says. */
    function measuredHeight(height: number) {
      return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const h = this.classList.contains("notch") ? height : 0;
        return { x: 0, y: 0, top: 0, left: 0, right: 44, bottom: h, width: 44, height: h, toJSON: () => ({}) };
      });
    }

    function pageIs(state: "visible" | "hidden") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
    }

    describe("a shown page answers at once (R3)", () => {
      it("beats when the page becomes visible, without waiting for the next tick", async () => {
        await mount();
        expect(mocks.notchReady).toHaveBeenCalledTimes(1);

        act(() => pageIs("visible"));

        expect(mocks.notchReady).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
      });

      it("does not beat when the page goes hidden", async () => {
        await mount();

        act(() => pageIs("hidden"));

        expect(mocks.notchReady).toHaveBeenCalledTimes(1);
      });

      it("stops listening when it unmounts", async () => {
        const view = await mount();
        view.unmount();

        act(() => pageIs("visible"));

        expect(mocks.notchReady).toHaveBeenCalledTimes(1);
      });
    });

    describe("a short notch reports its real height (R4)", () => {
      it("reports one ring at 52 px, not at the popover's 120 px floor", async () => {
        measuredHeight(52);
        mocks.snapshot = snapshotOf([account(1, "naim", 61)]);

        await mount();

        expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", 52);
      });

      it("reports the first run's lone plus at 52 px", async () => {
        measuredHeight(52);
        mocks.snapshot = snapshotOf([]);

        await mount();

        expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", 52);
      });

      it("still never reports a sliver for a bad measurement", async () => {
        measuredHeight(0);

        await mount();

        expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", NOTCH_MIN_HEIGHT);
        expect(NOTCH_MIN_HEIGHT).toBe(40);
      });
    });

    describe("the +N tile (U1)", () => {
      it("is the sticky row when accounts do not fit, and absent when they do", async () => {
        mocks.snapshot = snapshotOf(Array.from({ length: 7 }, (_, i) => account(i + 1, `acct${i + 1}`, 10)));
        await mount();

        const more = root().querySelector(".nrow-more");
        expect(more).not.toBeNull();
        expect(within(more as HTMLElement).getByText("+3")).toBeInTheDocument();
        expect(root().querySelectorAll(".nrow-more")).toHaveLength(1);
      });

      it("is not there for a notch whose accounts all fit", async () => {
        await mount();

        expect(root().querySelector(".nrow-more")).toBeNull();
      });
    });

    describe("the strict menu hold (R5, fix round 4b)", () => {
      /** The next menu request stays pending until the test settles it. */
      function pendingMenu() {
        let fail: (reason: Error) => void = () => {};
        mocks.notchShowMenu.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
        return { fail: () => act(async () => fail(new Error("no menu"))) };
      }

      /** The notch is as tall as `height.value` says. */
      function tallAs(height: { value: number }) {
        return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
          const h = this.classList.contains("notch") ? height.value : 0;
          return { x: 0, y: 0, top: 0, left: 0, right: 44, bottom: h, width: 44, height: h, toJSON: () => ({}) };
        });
      }

      /** A menu is requested (and, for `open`, is up) and a switch warning waits for its peek. */
      async function menuAndAWaitingPeek() {
        const menu = pendingMenu();
        const view = await mount();
        mocks.notchSetMode.mockClear();
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
        mocks.status = warning();
        view.rerender(<NotchPanel />);
        expect(mode()).toBe("collapsed");
        return { ...menu, view };
      }

      const passive: Array<[string, () => void]> = [
        ["a DOM pointer enter", () => fireEvent.pointerEnter(root())],
        ["a DOM pointer move", () => fireEvent.pointerMove(root())],
        ["a pointer down on the notch", () => fireEvent.pointerDown(root())],
        ["the window's focus", () => fireEvent.focus(window)],
        ["a polled pointer sample inside", () => mocks.pointer?.({ inside: true, overGrip: false })],
        ["a polled pointer sample over the grip", () => mocks.pointer?.({ inside: true, overGrip: true })],
        ["a polled pointer sample outside", () => mocks.pointer?.({ inside: false, overGrip: false })],
        ["the pointer leaving", () => fireEvent.pointerLeave(root())],
      ];

      for (const [name, event] of passive) {
        it(`is not ended by ${name}, while the request is still pending`, async () => {
          await menuAndAWaitingPeek();

          act(() => event());
          advance(PEEK_DELAY_MS * 3);

          expect(mode()).toBe("collapsed");
          expect(mocks.notchSetMode).not.toHaveBeenCalled();
        });
      }

      it("does not resize under an open menu whatever the pointer and focus do, and sends the last height once", async () => {
        const height = { value: 200 };
        tallAs(height);
        const menu = pendingMenu();
        const view = await mount();
        mocks.notchSetMode.mockClear();
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });

        height.value = 260;
        mocks.snapshot = snapshotOf([...THREE(), account(4, "extra", 5)]);
        view.rerender(<NotchPanel />);
        for (const [, event] of passive) act(() => event());
        height.value = 280;
        mocks.snapshot = snapshotOf([...THREE(), account(4, "extra", 5), account(5, "more", 5)]);
        view.rerender(<NotchPanel />);
        expect(mocks.notchSetMode).not.toHaveBeenCalled();

        await menu.fail();

        expect(mocks.notchSetMode).toHaveBeenCalledTimes(1);
        expect(mocks.notchSetMode).toHaveBeenCalledWith("collapsed", 280);
      });

      it("is ended by the current menu's own close, and the waiting peek opens", async () => {
        await menuAndAWaitingPeek();
        act(() => fireEvent.pointerEnter(root()));
        expect(mode()).toBe("collapsed");

        act(() => mocks.menuClosed?.());

        expect(mode()).toBe("peek");
        expect(mocks.notchSetMode).toHaveBeenLastCalledWith("peek", expect.any(Number));
      });

      it("is ended by the current menu's own rejection, and the waiting peek opens", async () => {
        const menu = await menuAndAWaitingPeek();
        act(() => fireEvent.focus(window));
        expect(mode()).toBe("collapsed");

        await menu.fail();

        expect(mode()).toBe("peek");
      });

      it("is not ended by an earlier request's rejection once a newer menu holds", async () => {
        const first = pendingMenu();
        const view = await mount();
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
        fireEvent.contextMenu(root(), { clientX: 6, clientY: 6 }); // a second request, the first still out
        mocks.status = warning();
        view.rerender(<NotchPanel />);

        await first.fail();
        act(() => fireEvent.pointerEnter(root()));

        expect(mode()).toBe("collapsed");
        expect(mocks.notchSetMode).not.toHaveBeenCalledWith("peek", expect.anything());
      });

      it("keeps an expanded notch open when the window is blurred, focused and entered during the menu, until it ends", async () => {
        const menu = pendingMenu();
        await mount();
        fireEvent.click(ringsButton()!);
        fireEvent.click(screen.getByRole("button", { name: /^More/ }));

        fireEvent.blur(window);
        fireEvent.pointerEnter(root());
        fireEvent.blur(window);
        expect(mode()).toBe("expanded");

        await menu.fail();

        // The blur was owed, and falls due when the menu ends.
        expect(mode()).toBe("collapsed");
      });

      it("lets Escape end the hold during a pending request, and the request's late close changes nothing", async () => {
        pendingMenu();
        const view = await mount();
        fireEvent.click(ringsButton()!);
        fireEvent.click(screen.getByRole("button", { name: /^More/ }));
        fireEvent.keyDown(window, { key: "Escape" });
        expect(mode()).toBe("collapsed");

        // The hold is gone: a warning now opens its peek without waiting for the menu.
        mocks.status = warning();
        view.rerender(<NotchPanel />);
        expect(mode()).toBe("peek");
        const calls = mocks.notchSetMode.mock.calls.length;

        act(() => mocks.menuClosed?.());

        expect(mode()).toBe("peek");
        expect(mocks.notchSetMode.mock.calls.length).toBe(calls);
      });

      it("still lets an explicit Escape or click act at once", async () => {
        pendingMenu();
        await mount();
        fireEvent.click(ringsButton()!);
        fireEvent.click(screen.getByRole("button", { name: /^More/ }));

        fireEvent.keyDown(window, { key: "Escape" });

        expect(mode()).toBe("collapsed");
      });
    });

    describe("what ends a menu's hold (R5)", () => {
      /** A menu is up and a switch warning arrives: the peek it opens is put off. */
      async function menuWithAWaitingPeek() {
        const view = await mount();
        mocks.notchSetMode.mockClear();
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
        mocks.status = warning();
        view.rerender(<NotchPanel />);
        expect(mode()).toBe("collapsed");
        return view;
      }

      it("is not ended by a pointer sample from the native watch, whichever way it says", async () => {
        await menuWithAWaitingPeek();

        act(() => mocks.pointer?.({ inside: true, overGrip: false }));
        act(() => mocks.pointer?.({ inside: false, overGrip: false }));
        act(() => mocks.pointer?.({ inside: true, overGrip: true }));

        expect(mode()).toBe("collapsed");
        expect(mocks.notchSetMode).not.toHaveBeenCalled();
      });

      it("is ended by the current menu's own close, which then lets the waiting peek through", async () => {
        await menuWithAWaitingPeek();
        act(() => mocks.pointer?.({ inside: true, overGrip: false }));

        act(() => mocks.menuClosed?.());

        expect(mode()).toBe("peek");
        expect(mocks.notchSetMode).toHaveBeenLastCalledWith("peek", expect.any(Number));
      });

      it("is ended by the current menu failing to open, as before", async () => {
        let fail: (reason: Error) => void = () => {};
        mocks.notchShowMenu.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
        const view = await mount();
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
        mocks.status = warning();
        view.rerender(<NotchPanel />);
        act(() => mocks.pointer?.({ inside: true, overGrip: false }));
        expect(mode()).toBe("collapsed");

        await act(async () => fail(new Error("no menu")));

        expect(mode()).toBe("peek");
      });

      it("is not ended by an earlier menu's rejection when the next menu is up", async () => {
        let failFirst: (reason: Error) => void = () => {};
        mocks.notchShowMenu.mockImplementationOnce(() => new Promise((_resolve, reject) => (failFirst = reject)));
        const view = await mount();
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
        fireEvent.pointerDown(root());
        fireEvent.contextMenu(root(), { clientX: 6, clientY: 6 });
        mocks.status = warning();
        view.rerender(<NotchPanel />);

        await act(async () => failFirst(new Error("late")));
        act(() => mocks.pointer?.({ inside: true, overGrip: false }));

        expect(mode()).toBe("collapsed");
        expect(mocks.notchSetMode).not.toHaveBeenCalledWith("peek", expect.anything());
      });
    });
  });
});
