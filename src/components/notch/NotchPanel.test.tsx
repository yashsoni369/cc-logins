import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetsText } from "@/lib/words";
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
const ringsButton = () => root().querySelector<HTMLElement>(".ntab");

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
    it("shows one dial and one line per limit for the account in use, and nothing of the others", async () => {
      await mount();

      expect(mode()).toBe("collapsed");
      expect(root().querySelectorAll(".ntab svg")).toHaveLength(1);
      expect(root().querySelector(".ntab")).toHaveTextContent(/^5h61%$/);
      expect(ringsButton()).toHaveAccessibleName(/naim.*61%/);
      expect(screen.getByRole("slider", { name: "Widget position" })).toBeInTheDocument();
    });

    it("shows an unknown reading as a dash, never zero", async () => {
      mocks.snapshot = snapshotOf([account(1, "naim", null, { usageStatus: "unknown" })]);
      await mount();

      expect(root().querySelector(".ntab b")).toHaveTextContent("–");
      expect(ringsButton()!.textContent).not.toMatch(/0/);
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

    it("collapses 2 seconds after the pointer leaves the peek", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      leaveNotch();
      advance(COLLAPSE_DELAY_MS - 1);
      expect(mode()).toBe("peek");
      advance(1);
      expect(mode()).toBe("collapsed");
    });

    it("stays when the pointer comes back within 2 seconds", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      leaveNotch();
      advance(COLLAPSE_DELAY_MS - 1);
      fireEvent.pointerEnter(root().querySelector(".npanel")!);
      advance(COLLAPSE_DELAY_MS);

      expect(mode()).toBe("peek");
    });

    it("expands on a click on the rings and never switches", async () => {
      await mount();

      fireEvent.click(ringsButton()!);

      expect(mode()).toBe("expanded");
      expect(mocks.switchAccount).not.toHaveBeenCalled();
    });

    it("folds an open notch 2 seconds after the pointer leaves, and not before", async () => {
      await mount();
      hoverRings();
      fireEvent.click(ringsButton()!);

      leaveNotch();
      advance(COLLAPSE_DELAY_MS - 1);
      expect(mode()).toBe("expanded");
      advance(1);
      expect(mode()).toBe("collapsed");
    });
  });

  describe("peek", () => {
    it("shows the same list as a click, the account in use first, and switches only on Switch", async () => {
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      const rows = within(within(root()).getByRole("list")).getAllByRole("listitem");
      expect(rows).toHaveLength(4);
      expect(rows[0]).toHaveTextContent("naim");
      expect(rows[0]).toHaveTextContent("In use");
      expect(mocks.switchAccount).not.toHaveBeenCalled();

      await act(async () => void fireEvent.click(within(root()).getByRole("button", { name: "Switch to personal" })));
      expect(mocks.switchAccount).toHaveBeenCalledWith(2);
    });

    it("shows the time the limit resets and no reading age", async () => {
      const resetsAt = mocks.snapshot!.environments[0]!.accounts[0]!.usage!.fiveHour!.resetsAt!;
      const at = resetsText(resetsAt, "24h", Date.now())!.replace(/\u00a0/g, " ");
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      expect(at).toMatch(/\d\d:\d\d/);
      expect(root().querySelector(".lbar > .lbar-word")).toHaveTextContent(at);
      expect(root().textContent).not.toMatch(/updated/i);
    });

    it("labels a stale reading with its age", async () => {
      mocks.snapshot = snapshotOf([account(1, "naim", 61, { usageStatus: "stale", usageAgeSeconds: 14 * 60 })]);
      await mount();
      hoverRings();
      advance(PEEK_DELAY_MS);

      expect(root().querySelector(".npanel")).toHaveTextContent(/Updated 14 min ago/);
    });

    it("says when the account is signed out, and offers the sign-in", async () => {
      mocks.snapshot = snapshotOf([account(1, "naim", 61, { usageStatus: "reloginrequired" })]);
      await mount();
      expect(root().querySelector(".ntab")).toHaveTextContent("!sign in");
      hoverRings();
      advance(PEEK_DELAY_MS);

      expect(root().querySelector(".npanel")).toHaveTextContent(/is signed out/);
      fireEvent.click(within(root()).getByRole("button", { name: "Sign in: naim" }));
      expect(mocks.openMain).toHaveBeenCalledWith("home");
      expect(mode()).toBe("collapsed");
    });

    it("says no accounts yet when there are none, and the + opens the main window", async () => {
      mocks.snapshot = snapshotOf([]);
      await mount();

      fireEvent.click(screen.getByRole("button", { name: /no accounts yet/i }));
      expect(mocks.openMain).toHaveBeenCalledWith("home");
      expect(mode()).toBe("collapsed");

      hoverRings();
      advance(PEEK_DELAY_MS);
      expect(within(root()).getByText("No accounts yet")).toBeInTheDocument();
      fireEvent.click(within(root()).getByRole("button", { name: "Add an account" }));
      expect(mocks.openMain).toHaveBeenCalledTimes(2);
      expect(mocks.openMain).toHaveBeenLastCalledWith("home");
    });
  });

  describe("expanded", () => {
    it("says what the numbers are, then lists the account in use and the others", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      expect(root().querySelector(".nbar")).toHaveTextContent("Your accounts% used");
      expect(root().querySelector(".nacc")).toHaveTextContent(/naim.*5h.*61%.*In use/);
      expect(within(root()).getByRole("button", { name: "Switch to personal" })).toBeInTheDocument();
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

    it("collapses on losing focus", async () => {
      await mount();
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

      fireEvent.keyDown(window, { key: "Escape" });
      hoverRings();
      advance(1000);
      expect(mode()).toBe("collapsed");

      leaveNotch();
      hoverRings();
      advance(PEEK_DELAY_MS);
      expect(mode()).toBe("peek");
    });

    it("opens the main window from its menu", async () => {
      await mount();
      fireEvent.click(ringsButton()!);

      fireEvent.click(screen.getByRole("button", { name: "More" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Open CC Logins" }));

      expect(mocks.openMain).toHaveBeenCalledWith(undefined);
      expect(mode()).toBe("collapsed");
    });

    it("moves between rows with the arrow keys", async () => {
      await mount();
      fireEvent.click(ringsButton()!);
      const rows = Array.from(root().querySelectorAll<HTMLElement>(".ngo"));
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

    it("opens the peek by itself with the countdown, Switch now and Stay for 1 hour, without taking focus", async () => {
      mocks.status = warning();
      await mount();

      expect(mode()).toBe("peek");
      const head = root().querySelector(".nbar");
      expect(head).toHaveTextContent("Moving to personal in 23s");
      expect(within(root()).getByRole("button", { name: "Switch now" })).toBeInTheDocument();
      expect(document.activeElement).toBe(document.body);

      advance(5000);
      expect(head).toHaveTextContent("Moving to personal in 18s");
    });

    it("stays open when the pointer passes, and Stay for 1 hour pauses auto-switch", async () => {
      mocks.status = warning();
      await mount();

      hoverRings();
      leaveNotch();
      advance(2000);
      expect(mode()).toBe("peek");

      fireEvent.click(within(root()).getByRole("button", { name: "Stay for 1 hour" }));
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
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.click(ringsButton()!);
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

      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.click(ringsButton()!);
      expect(mocks.notchSetMode).toHaveBeenLastCalledWith("expanded", expect.any(Number));
    });
  });

  describe("native menu", () => {
    it("opens at the pointer on a right-click, in every size and over a row", async () => {
      await mount();
      fireEvent.contextMenu(ringsButton()!, { clientX: 12, clientY: 34 });
      expect(mocks.notchShowMenu).toHaveBeenLastCalledWith(12, 34);

      fireEvent.click(ringsButton()!);
      const row = within(root()).getByRole("button", { name: /^personal, / });
      fireEvent.contextMenu(row, { clientX: 100, clientY: 200 });
      expect(mocks.notchShowMenu).toHaveBeenLastCalledWith(100, 200);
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

      fireEvent.contextMenu(root().querySelector(".npanel")!, { clientX: 5, clientY: 5 });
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
      fireEvent.contextMenu(root().querySelector(".npanel")!, { clientX: 5, clientY: 5 });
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

      expect(screen.getByText("Sample data. These are not your real accounts.")).toBeInTheDocument();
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
