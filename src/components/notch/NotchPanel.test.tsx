import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Account, DaemonStatus, NotchStatus, Settings, Snapshot } from "@/types";

const mocks = vi.hoisted(() => ({
  backend: true,
  status: null as DaemonStatus | null,
  snapshot: null as Snapshot | null,
  notchStatus: null as NotchStatus | null,
  switchAccount: vi.fn().mockResolvedValue(undefined),
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshSnapshot: vi.fn(),
  snooze: vi.fn().mockResolvedValue(undefined),
  resume: vi.fn().mockResolvedValue(undefined),
  update: vi.fn().mockResolvedValue(undefined),
  notchSetMode: vi.fn(),
  notchShowMenu: vi.fn(),
  openMain: vi.fn(),
  windowHide: vi.fn(),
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
  getCurrentWindow: () => ({
    hide: mocks.windowHide,
    onFocusChanged: async () => () => {},
  }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => mocks.backend,
  switchAccount: mocks.switchAccount,
  refreshSnapshot: mocks.refreshSnapshot,
  notchSetMode: mocks.notchSetMode,
  notchShowMenu: mocks.notchShowMenu,
  openMain: mocks.openMain,
  getNotchStatus: async () => ({ data: mocks.notchStatus, live: mocks.backend }),
  onNotchStatus: async () => () => {},
  onNotchPointer: async () => () => {},
}));

import NotchPanel, { COLLAPSE_DELAY_MS, PEEK_DELAY_MS } from "@/components/notch/NotchPanel";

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

function account(number: number, alias: string, pct: number | null, extra: Partial<Account> = {}): Account {
  return {
    number,
    email: `${alias}@example.com`,
    alias,
    active: number === 1,
    usageStatus: "ok",
    usage:
      pct === null
        ? undefined
        : { fiveHour: { pct, resetsAt: new Date(Date.now() + 90 * 60_000).toISOString() } },
    ...extra,
  };
}

function snapshotOf(accounts: Account[]): Snapshot {
  return {
    schemaVersion: 1,
    activeAccountNumber: 1,
    environments: [
      { id: "native", label: "Native", path: "", kind: "native", status: "live", accounts },
    ],
  };
}

const FOUR = [
  account(1, "naim", 61),
  account(2, "personal", 31),
  account(3, "work", 82),
  account(4, "spare", 3, { usageStatus: "disabled" }),
];

function daemon(phase: DaemonStatus["phase"], revision = 1): DaemonStatus {
  return { revision, policyRevision: revision, phase, updatedAt: "2026-07-28T12:00:00Z" };
}

const root = () => document.querySelector(".notch") as HTMLElement;
const mode = () => root().dataset.mode;
const ringsButton = () => root().querySelector<HTMLElement>(".notch-hit");

/** Run timers and the promise work behind them. */
function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** Mount and let the first status read settle. */
async function mount() {
  const view = render(<NotchPanel />);
  await act(async () => {});
  return view;
}

function hoverRings() {
  fireEvent.pointerEnter(ringsButton() ?? root());
}

function leaveNotch() {
  fireEvent.pointerLeave(root());
}

describe("NotchPanel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    window.history.pushState({}, "", "/notch.html");
    mocks.backend = true;
    mocks.status = daemon({ kind: "monitoring" });
    mocks.snapshot = snapshotOf(FOUR);
    mocks.notchStatus = {
      supported: true,
      enabled: true,
      active: true,
      reason: null,
      shape: "curved",
      offset: null,
      mode: "collapsed",
    };
    mocks.notchSetMode.mockImplementation(async (next: NotchStatus["mode"]) => ({ ...mocks.notchStatus, mode: next }));
    mocks.notchShowMenu.mockResolvedValue(undefined);
    mocks.openMain.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("collapsed", () => {
    it("is 44 px wide with one ring per account and a dot on the active one", async () => {
      await mount();

      expect(mode()).toBe("collapsed");
      expect(root().querySelectorAll(".usage-ring")).toHaveLength(4);
      expect(root().querySelectorAll(".nrow.is-active .mark.on")).toHaveLength(1);
      expect(screen.getByRole("slider", { name: "Notch position" })).toBeInTheDocument();
    });

    it("shows four rings and +N for the accounts that do not fit the five rows", async () => {
      mocks.snapshot = snapshotOf(Array.from({ length: 7 }, (_, i) => account(i + 1, `acct${i + 1}`, 10)));
      await mount();

      expect(root().querySelectorAll(".usage-ring")).toHaveLength(4);
      expect(within(root()).getByText("+3")).toBeInTheDocument();
    });

    it("reads an unknown usage as two dots, never zero", async () => {
      mocks.snapshot = snapshotOf([account(1, "naim", null, { usageStatus: "unknown" })]);
      await mount();

      expect(root().querySelector(".usage-ring text")).toHaveTextContent("··");
    });

    it("takes its shape from the backend", async () => {
      mocks.notchStatus = { ...mocks.notchStatus!, shape: "square" };
      await mount();

      expect(root().dataset.shape).toBe("square");
    });

    it("is curved until the backend says otherwise", async () => {
      await mount();

      expect(root().dataset.shape).toBe("curved");
    });
  });

  describe("hover and click", () => {
    it("peeks after 120 ms on the rings, not before", async () => {
      await mount();

      hoverRings();
      advance(PEEK_DELAY_MS - 1);
      expect(mode()).toBe("collapsed");
      advance(1);
      expect(mode()).toBe("peek");
    });

    it("does not peek when the pointer is gone before 120 ms", async () => {
      await mount();

      hoverRings();
      advance(60);
      leaveNotch();
      advance(500);

      expect(mode()).toBe("collapsed");
    });

    it("never peeks while the pointer is on the grip", async () => {
      await mount();

      fireEvent.pointerEnter(screen.getByRole("slider"));
      advance(1000);

      expect(mode()).toBe("collapsed");
    });

    it("collapses 350 ms after the pointer leaves the peek", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      leaveNotch();
      advance(COLLAPSE_DELAY_MS - 1);
      expect(mode()).toBe("peek");
      advance(1);
      expect(mode()).toBe("collapsed");
    });

    it("stays when the pointer comes back inside 350 ms", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      leaveNotch();
      advance(200);
      fireEvent.pointerEnter(root().querySelector(".notch-peek")!);
      advance(1000);

      expect(mode()).toBe("peek");
    });

    it("expands on a click on the rings and never switches", async () => {
      await mount();

      fireEvent.click(ringsButton()!);

      expect(mode()).toBe("expanded");
      expect(mocks.switchAccount).not.toHaveBeenCalled();
    });

    it("expands on a click on the peek", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      fireEvent.click(root().querySelector(".notch-peek")!);

      expect(mode()).toBe("expanded");
    });

    it("stays expanded when the pointer leaves", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      leaveNotch();
      advance(2000);

      expect(mode()).toBe("expanded");
    });
  });

  describe("peek", () => {
    it("lists every account read-only: no row is a button", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      const list = within(root()).getByRole("list");
      expect(within(list).getAllByRole("listitem")).toHaveLength(4);
      expect(within(list).queryAllByRole("button")).toHaveLength(0);
      expect(within(root()).queryByRole("button", { name: /switch/i })).not.toBeInTheDocument();
      expect(within(list).getByText("held out")).toBeInTheDocument();
    });

    it("shows when the binding window resets and no reading age", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      expect(within(root()).getAllByText("5h").length).toBeGreaterThan(0);
      expect(root().textContent).toMatch(/1h 3\dm|1h 29m|1h 30m/);
      expect(root().textContent).not.toMatch(/updated/i);
    });

    it("labels a stale reading with its age and an account that needs a fresh sign-in", async () => {
      mocks.snapshot = snapshotOf([
        account(1, "naim", 61, { usageStatus: "stale", usageAgeSeconds: 14 * 60 }),
        account(2, "work", 78, { usageStatus: "reloginrequired" }),
      ]);
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      expect(within(root()).getByText("stale 14m")).toBeInTheDocument();
      expect(within(root()).getByText("Re-login")).toBeInTheDocument();
    });

    it("says no accounts yet when there are none, and the + opens the main window", async () => {
      mocks.snapshot = snapshotOf([]);
      await mount();

      fireEvent.click(screen.getByRole("button", { name: /no accounts yet/i }));
      expect(mocks.openMain).toHaveBeenCalledWith("home");
      expect(mode()).toBe("collapsed");

      hoverRings();
      advance(PEEK_DELAY_MS);
      expect(within(root()).getByText("No accounts yet — open the app to add one.")).toBeInTheDocument();
      fireEvent.click(within(root()).getByRole("button", { name: "Open app" }));
      expect(mocks.openMain).toHaveBeenCalledTimes(2);
      expect(mocks.openMain).toHaveBeenLastCalledWith("home");
    });
  });

  describe("expanded", () => {
    it("shows the head with open, menu and collapse, then the popover's content", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      const head = root().querySelector(".notch-head") as HTMLElement;
      expect(within(head).getByRole("button", { name: "Open the main window" })).toBeInTheDocument();
      expect(within(head).getByRole("button", { name: /^More/ })).toBeInTheDocument();
      expect(within(head).getByRole("button", { name: "Collapse" })).toBeInTheDocument();
      expect(within(root()).getByRole("button", { name: /personal/i })).toBeInTheDocument();
    });

    it("collapses on Escape through notchSetMode and never hides the window", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      mocks.notchSetMode.mockClear();

      fireEvent.keyDown(window, { key: "Escape" });

      expect(mode()).toBe("collapsed");
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("collapsed", expect.any(Number));
      expect(mocks.windowHide).not.toHaveBeenCalled();
    });

    it("collapses on the collapse button and on losing focus", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
      expect(mode()).toBe("collapsed");

      fireEvent.click(ringsButton()!);
      expect(mode()).toBe("expanded");
      fireEvent.blur(window);
      expect(mode()).toBe("collapsed");
      expect(mocks.windowHide).not.toHaveBeenCalled();
    });

    it("does not peek again while the pointer is still on the notch after a collapse", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);
      fireEvent.click(root().querySelector(".notch-peek")!);

      fireEvent.keyDown(window, { key: "Escape" });
      hoverRings();
      advance(1000);
      expect(mode()).toBe("collapsed");

      leaveNotch();
      hoverRings();
      advance(PEEK_DELAY_MS);
      expect(mode()).toBe("peek");
    });

    it("opens the main window from the arrow", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      fireEvent.click(screen.getByRole("button", { name: "Open the main window" }));

      expect(mocks.openMain).toHaveBeenCalledWith();
    });

    it("moves between rows with the arrow keys", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      const rows = Array.from(root().querySelectorAll<HTMLElement>(".pop-item:not(:disabled)"));
      expect(rows.length).toBeGreaterThan(1);

      rows[0]!.focus();
      fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(rows[1]);
      fireEvent.keyDown(rows[1]!, { key: "ArrowUp" });
      expect(document.activeElement).toBe(rows[0]);
    });
  });

  describe("daemon warning", () => {
    const warning = () =>
      daemon({ kind: "warning", from: 1, to: 2, deadline: new Date(Date.now() + 23_000).toISOString() });

    it("opens the peek by itself with the countdown, Switch now and Hold 1h, without taking focus", async () => {
      mocks.status = warning();
      await mount();

      expect(mode()).toBe("peek");
      expect(within(root()).getByText("Switch planned to personal")).toBeInTheDocument();
      expect(within(root()).getByText("switching in 23s")).toBeInTheDocument();
      expect(within(root()).getByRole("button", { name: "Switch now" })).toBeInTheDocument();
      expect(document.activeElement).toBe(document.body);

      advance(5000);
      expect(within(root()).getByText("switching in 18s")).toBeInTheDocument();
    });

    it("stays open when the pointer passes, and Hold 1h pauses auto-switch", async () => {
      mocks.status = warning();
      await mount();

      hoverRings();
      leaveNotch();
      advance(2000);
      expect(mode()).toBe("peek");

      fireEvent.click(within(root()).getByRole("button", { name: "Hold 1h" }));
      expect(mocks.snooze).toHaveBeenCalledWith(3600);
    });

    it("Switch now switches to the planned account", async () => {
      mocks.status = warning();
      await mount();

      await act(async () => {
        fireEvent.click(within(root()).getByRole("button", { name: "Switch now" }));
      });

      expect(mocks.switchAccount).toHaveBeenCalledWith(2);
    });

    it("folds back when the warning is over", async () => {
      mocks.status = warning();
      const { rerender } = await mount();
      expect(mode()).toBe("peek");

      mocks.status = daemon({ kind: "monitoring" }, 2);
      rerender(<NotchPanel />);

      expect(mode()).toBe("collapsed");
    });

    it("leaves a notch the user already expanded alone", async () => {
      const { rerender } = await mount();
      fireEvent.click(ringsButton()!);

      mocks.status = warning();
      rerender(<NotchPanel />);
      expect(mode()).toBe("expanded");
    });
  });

  describe("refreshing", () => {
    it("never asks for a fresh reading on mount, peek or expand", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);
      fireEvent.click(root().querySelector(".notch-peek")!);
      advance(5000);

      expect(mocks.refreshSnapshot).not.toHaveBeenCalled();
    });
  });

  describe("sizing", () => {
    it("reports each size to the backend with the measured height", async () => {
      await mount();
      expect(mocks.notchSetMode).toHaveBeenCalledWith("collapsed", expect.any(Number));

      hoverRings();
      advance(PEEK_DELAY_MS);
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("peek", expect.any(Number));

      fireEvent.click(root().querySelector(".notch-peek")!);
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("expanded", expect.any(Number));
    });
  });

  describe("native menu", () => {
    it("opens at the pointer on a right-click, in every size and over a row", async () => {
      await mount();
      fireEvent.contextMenu(ringsButton()!, { clientX: 12, clientY: 34 });
      expect(mocks.notchShowMenu).toHaveBeenLastCalledWith(12, 34);

      fireEvent.click(ringsButton()!);
      const row = within(root()).getByRole("button", { name: /personal/i });
      fireEvent.contextMenu(row, { clientX: 100, clientY: 200 });
      expect(mocks.notchShowMenu).toHaveBeenLastCalledWith(100, 200);
    });

    it("opens under the more button, with no point", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      fireEvent.click(screen.getByRole("button", { name: /^More/ }));

      expect(mocks.notchShowMenu).toHaveBeenCalledWith(undefined, undefined);
    });

    it("keeps an expanded notch open on blur while the menu is up, until the menu ends", async () => {
      const menu = pendingMenu();
      await mount();
      fireEvent.click(ringsButton()!);
      fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });

      fireEvent.blur(window);
      expect(mode()).toBe("expanded");

      fireEvent.pointerEnter(root());
      fireEvent.blur(window);
      expect(mode()).toBe("expanded");

      await menu.end();
      expect(mode()).toBe("collapsed");
    });

    /** The next menu request stays pending until the test ends the menu by rejecting it. */
    function pendingMenu() {
      let fail: (reason: Error) => void = () => {};
      mocks.notchShowMenu.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
      return { end: () => act(async () => fail(new Error("menu over"))) };
    }

    it("keeps a peek open when the pointer leaves for the menu", async () => {
      const menu = pendingMenu();
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      fireEvent.contextMenu(root().querySelector(".notch-peek")!, { clientX: 5, clientY: 5 });
      leaveNotch();
      advance(2000);
      expect(mode()).toBe("peek");

      // Back on the notch, then away again: only the menu's own end ends its hold (R5).
      fireEvent.pointerEnter(root());
      leaveNotch();
      advance(COLLAPSE_DELAY_MS);
      expect(mode()).toBe("peek");

      await menu.end();
      advance(COLLAPSE_DELAY_MS);
      expect(mode()).toBe("collapsed");
    });

    it("folds a peek that the pointer left for the menu once the menu ends, not when the window is focused again", async () => {
      const menu = pendingMenu();
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);
      fireEvent.contextMenu(root().querySelector(".notch-peek")!, { clientX: 5, clientY: 5 });
      leaveNotch();

      fireEvent.focus(window);
      advance(COLLAPSE_DELAY_MS);

      expect(mode()).toBe("peek");

      await menu.end();
      advance(COLLAPSE_DELAY_MS);

      expect(mode()).toBe("collapsed");
    });

    it("lets go of the hold when no menu came up", async () => {
      mocks.notchShowMenu.mockRejectedValue(new Error("no menu"));
      await mount();
      fireEvent.click(ringsButton()!);

      await act(async () => {
        fireEvent.contextMenu(root(), { clientX: 5, clientY: 5 });
      });
      fireEvent.blur(window);

      expect(mode()).toBe("collapsed");
    });
  });

  describe("sample data (no backend)", () => {
    beforeEach(() => {
      mocks.backend = false;
    });

    it("says so, above the notch", async () => {
      await mount();

      expect(screen.getByText(/Sample data — these are not your real accounts or usage\./)).toBeInTheDocument();
    });

    it("renders a scenario from the query string", async () => {
      window.history.pushState({}, "", "/notch.html?scenario=02");
      await mount();

      expect(mode()).toBe("peek");
    });

    it("does not fold on blur, since a browser page loses focus all the time", async () => {
      window.history.pushState({}, "", "/notch.html?scenario=03");
      await mount();
      expect(mode()).toBe("expanded");

      fireEvent.blur(window);

      expect(mode()).toBe("expanded");
    });
  });

  describe("with a backend", () => {
    it("ignores a scenario in the query string", async () => {
      window.history.pushState({}, "", "/notch.html?scenario=03");
      await mount();

      expect(mode()).toBe("collapsed");
      expect(screen.queryByText(/Sample data/)).not.toBeInTheDocument();
    });
  });
});
