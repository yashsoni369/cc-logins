import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SETTINGS } from "@/lib/api";
import { refillTime } from "@/lib/words";
import type { Account, DaemonStatus, Settings, Snapshot } from "@/types";

const mocks = vi.hoisted(() => ({
  status: null as DaemonStatus | null,
  snapshot: null as Snapshot | null,
  settings: null as Settings | null,
  backend: false,
  switchAccount: vi.fn(),
  setAccountEnabled: vi.fn(),
  refreshSnapshot: vi.fn(),
  openMain: vi.fn(),
  quitApp: vi.fn(),
  refresh: vi.fn(),
  snooze: vi.fn(),
  resume: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/useDaemonStatus", () => ({
  useDaemonStatus: () => ({ status: mocks.status, live: true, loading: false, error: null }),
}));
vi.mock("@/lib/useSnapshot", () => ({
  useSnapshot: () => ({ snapshot: mocks.snapshot, live: true, loading: false, error: null, refresh: mocks.refresh }),
}));
vi.mock("@/lib/useSettings", () => ({
  useSettings: () => ({
    snapshot: null,
    settings: mocks.settings,
    live: true,
    loading: false,
    error: null,
    update: mocks.update,
    snooze: mocks.snooze,
    resume: mocks.resume,
  }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => mocks.backend,
  switchAccount: mocks.switchAccount,
  setAccountEnabled: mocks.setAccountEnabled,
  refreshSnapshot: mocks.refreshSnapshot,
  openMain: mocks.openMain,
  quitApp: mocks.quitApp,
}));

import PopoverPanel from "@/components/PopoverPanel";

const NOW = Date.parse("2026-07-28T12:00:00Z");
const inHours = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

const active: Account = { number: 1, email: "active@example.com", alias: "Active", active: true, usageStatus: "ok", usage: { sevenDay: { pct: 99 } } };
const next: Account = { number: 2, email: "next@example.com", alias: "Next", active: false, usageStatus: "ok", usage: { sevenDay: { pct: 10 } } };

let revision = 0;
function phase(kind: DaemonStatus["phase"]) {
  revision += 1;
  mocks.status = { revision, policyRevision: revision, phase: kind, updatedAt: inHours(0) };
}
function accounts(...list: Account[]) {
  mocks.snapshot = {
    schemaVersion: 1,
    activeAccountNumber: 1,
    environments: [{ id: "native", label: "Native", path: "", kind: "native", status: "live", accounts: list }],
  };
}
const row = (name: string) => within(screen.getByRole("list", { name: "Your other accounts" })).getByTitle(name).closest<HTMLElement>(".nacc")!;
const plain = (text: string | null) => (text ?? "").replace(/\u00a0/g, " ");

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  for (const call of [mocks.switchAccount, mocks.setAccountEnabled, mocks.openMain, mocks.quitApp, mocks.refresh, mocks.snooze, mocks.resume, mocks.update]) {
    call.mockResolvedValue(undefined);
  }
  mocks.backend = false;
  mocks.settings = { ...DEFAULT_SETTINGS, autoSwitchEnabled: true, clockFormat: "24h", displayMode: "used" };
  phase({ kind: "monitoring" });
  accounts(active, next);
});
afterEach(() => vi.useRealTimers());

describe("the small panel says what the backend says", () => {
  it("does not read high use as a switch or as empty", () => {
    render(<PopoverPanel />);
    expect(screen.getByText("What's used")).toBeInTheDocument();
    expect(screen.queryByText(/Moving to|empty/i)).not.toBeInTheDocument();
  });

  it("counts a planned switch down without doing it itself at zero", () => {
    phase({ kind: "warning", from: 1, to: 2, deadline: new Date(NOW + 2000).toISOString() });
    render(<PopoverPanel />);
    expect(screen.getByText("Moving to Next in 2s")).toBeInTheDocument();

    act(() => void vi.advanceTimersByTime(3000));
    expect(screen.getByText("Moving to Next now")).toBeInTheDocument();
    expect(mocks.switchAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Stay for 1 hour" }));
    expect(mocks.snooze).toHaveBeenCalledWith(3600);
    fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
    expect(mocks.switchAccount).toHaveBeenCalledWith(2);
  });

  it("says until when it stays, and starts again on request", () => {
    phase({ kind: "paused", until: inHours(1) });
    const { rerender } = render(<PopoverPanel />);
    expect(screen.getByText(/^Staying here until/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start now" }));
    expect(mocks.resume).toHaveBeenCalledOnce();

    phase({ kind: "cooldown", until: inHours(0.1) });
    rerender(<PopoverPanel />);
    expect(screen.getByText(/^Just switched\. It stays here at least until/)).toBeInTheDocument();
  });

  it("says when everything is empty, and when the first one is back", () => {
    phase({ kind: "exhausted", earliestReset: null });
    const { rerender } = render(<PopoverPanel />);
    expect(screen.getByText("Everything is empty")).toBeInTheDocument();

    phase({ kind: "exhausted", earliestReset: inHours(2) });
    rerender(<PopoverPanel />);
    const when = plain(refillTime(inHours(2), "24h", NOW));
    expect(screen.getByText(`Empty until ${when}`)).toBeInTheDocument();
  });

  it("blocks every change after a switch that stopped halfway, and shows the exact reason", () => {
    phase({ kind: "recoveryRequired", detail: "journal requires repair" });
    render(<PopoverPanel />);
    expect(screen.getByText("Needs a restart")).toBeInTheDocument();
    expect(screen.getByText("journal requires repair")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch to Next" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Auto-switch" })).toBeDisabled();
  });

  it("says when the numbers are old", () => {
    phase({ kind: "degraded", reason: "usageUnknown" });
    accounts({ ...active, usageStatus: "stale", usageAgeSeconds: 40 * 60 }, next);
    render(<PopoverPanel />);
    expect(screen.getByTitle("Updated 40 min ago")).toBeInTheDocument();
    expect(screen.getByText("Claude sent no numbers this time. CC Logins keeps trying.")).toBeInTheDocument();
  });

  it("says when there are no accounts, or none could be loaded", () => {
    accounts();
    const { rerender } = render(<PopoverPanel />);
    expect(screen.getByText("No accounts yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    expect(mocks.openMain).toHaveBeenCalledWith("home");

    mocks.snapshot = null;
    rerender(<PopoverPanel />);
    expect(screen.getByText("Can't load your accounts")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});

describe("the other accounts", () => {
  it("switches only when asked", () => {
    render(<PopoverPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^Next, / }));
    expect(mocks.switchAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Next" }));
    expect(mocks.switchAccount).toHaveBeenCalledWith(2);
  });

  it("says in plain words why a switch failed", async () => {
    mocks.switchAccount.mockRejectedValue(new Error("Try again later."));
    render(<PopoverPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to Next" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again later.");
    expect(screen.getByRole("button", { name: "Switch to Next" })).toBeEnabled();
  });

  it("offers a sign-in, not a switch, when the sign-in has ended", () => {
    accounts(active, { ...next, usageStatus: "reloginrequired" });
    render(<PopoverPanel />);
    expect(within(row("Next")).getByText("Signed out")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to Next" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in: Next" }));
    expect(mocks.openMain).toHaveBeenCalledWith("home");
  });

  it("opens a row with its limits, and pauses it from there", () => {
    accounts(active, { ...next, usage: { fiveHour: { pct: 90, resetsAt: inHours(2) }, sevenDay: { pct: 40, resetsAt: inHours(100) } } });
    render(<PopoverPanel />);
    const open = screen.getByRole("button", { name: /^Next, / });
    fireEvent.click(open);

    expect(open).toHaveAttribute("aria-expanded", "true");
    expect(within(row("Next")).getByText("90% used")).toBeInTheDocument();
    expect(within(row("Next")).getByText("40% used")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(mocks.setAccountEnabled).toHaveBeenCalledWith(2, false);
  });

  // The number is the fullest limit's, so the time beside it must be too.
  it("gives the reset of the same limit the number is about", () => {
    accounts(active, { ...next, usage: { fiveHour: { pct: 90, resetsAt: inHours(2) }, sevenDay: { pct: 40, resetsAt: inHours(100) } } });
    render(<PopoverPanel />);
    const when = plain(refillTime(inHours(2), "24h", NOW));
    expect(within(row("Next")).getByText(`5-hour, ${when}`)).toBeInTheDocument();
  });

  it("falls back to the backend's own words when there is no exact time", () => {
    accounts(active, { ...next, usage: { sevenDay: { pct: 10, countdown: "4h 21m" } } });
    render(<PopoverPanel />);
    expect(within(row("Next")).getByText("Week, in 4h 21m")).toBeInTheDocument();
  });

  it("never shows an account without a reading as zero", () => {
    accounts(active, { ...next, usage: undefined });
    render(<PopoverPanel />);
    expect(within(row("Next")).getByText("No usage data yet")).toBeInTheDocument();
    expect(row("Next")).not.toHaveTextContent("0%");
  });

  it("marks the one auto-switch would pick", () => {
    render(<PopoverPanel />);
    expect(within(row("Next")).getByText("Next", { selector: ".npill" })).toBeInTheDocument();
  });

  it("keeps a long name whole for the ear and the tooltip", () => {
    const long = "production-account-for-the-main-workspace-europe-west";
    accounts({ ...active, alias: long }, { ...next, alias: undefined, email: "yash@really-long-company-domain-name-with-subdomains.co.uk" });
    render(<PopoverPanel />);
    expect(screen.getByRole("heading", { name: long })).toHaveAttribute("title", long);
    const masked = "y•••@really-long-company-domain-name-with-subdomains.co.uk";
    expect(screen.getByTitle(masked)).toHaveTextContent(masked);
  });

  it("moves between the rows with the arrow keys", () => {
    accounts(active, next, { ...next, number: 3, alias: "Third" });
    render(<PopoverPanel />);
    const [first, second] = [screen.getByRole("button", { name: /^Next, / }), screen.getByRole("button", { name: /^Third, / })];
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(first).toHaveFocus();
  });
});

describe("the small panel's controls", () => {
  it.each([
    ["monitoring" as const, true],
    ["disabled" as const, false],
  ])("shows auto-switch as the backend has it (%s) and flips it", (kind, on) => {
    phase({ kind });
    render(<PopoverPanel />);
    const toggle = screen.getByRole("switch", { name: "Auto-switch" });
    expect(toggle).toHaveAttribute("aria-checked", String(on));
    fireEvent.click(toggle);
    expect(mocks.update).toHaveBeenCalledWith({ autoSwitchEnabled: !on });
  });

  const menu = () => {
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    return within(screen.getByRole("menu", { name: "More" }));
  };

  it("has a menu for the rest, with no widget choice in the tray", () => {
    render(<PopoverPanel />);
    expect(menu().getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Settings", "Stay here for 1 hour", "Quit CC Logins"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Stay here for 1 hour" }));
    expect(mocks.snooze).toHaveBeenCalledWith(3600);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(menu().getByRole("menuitem", { name: "Settings" }));
    expect(mocks.openMain).toHaveBeenCalledWith("settings");
    fireEvent.click(menu().getByRole("menuitem", { name: "Quit CC Logins" }));
    expect(mocks.quitApp).toHaveBeenCalledOnce();
  });

  it("closes only the menu on Escape, and gives the focus back", () => {
    render(<PopoverPanel />);
    const items = menu().getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
    expect(items[2]).toHaveFocus();

    const escape = !fireEvent.keyDown(items[2]!, { key: "Escape" });
    expect(escape).toBe(true); // Handled, so the panel behind it stays open.
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More" })).toHaveFocus();
  });

  it("checks the numbers only when asked, and says when it can check again", async () => {
    mocks.backend = true;
    mockWindows("popover");
    mockIPC((command) => (command === "history_samples" ? [] : undefined), { shouldMockEvents: true });
    mocks.refreshSnapshot.mockResolvedValue({ refreshed: false, retryAfterSeconds: 30 });
    render(<PopoverPanel />);
    expect(mocks.refreshSnapshot).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Check the numbers now" })));
    expect(mocks.refreshSnapshot).toHaveBeenCalledOnce();
    // A refused check must not look like one that found nothing new.
    expect(screen.getByTitle("These are the newest numbers")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check the numbers now" })).toBeDisabled();
    // The window calls are dynamic imports: let them land while the window is still there.
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
  });
});
