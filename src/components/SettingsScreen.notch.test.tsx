import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NotchStatus, SettingsSnapshot } from "@/types";

const mocks = vi.hoisted(() => ({
  status: null as null | { data: unknown; live: boolean },
  onStatus: null as null | ((status: unknown) => void),
  quitApp: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  getNotchStatus: async () => mocks.status,
  onNotchStatus: async (handler: (status: unknown) => void) => {
    mocks.onStatus = handler;
    return () => {};
  },
  quitApp: mocks.quitApp,
}));

import SettingsScreen from "@/components/SettingsScreen";
import { settingsProps } from "@/test/settingsProps";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseUpdateResult } from "@/lib/useUpdate";

const confirmed: SettingsSnapshot = {
  revision: 2,
  settings: {
    autoSwitchEnabled: false,
    autoSwitchPausedUntil: null,
    threshold: 90,
    cooldownSeconds: 300,
    hysteresisPct: 10,
    unhealthyTicks: 3,
    strategy: "most-headroom",
    graceSeconds: 60,
    notifyOnSwitch: true,
    notifyOnExhausted: true,
    notifyOnExpiry: false,
    startAtLogin: false,
    autoCheckUpdates: true,
    historyRetentionDays: 14,
    theme: "system",
    clockFormat: "system",
    claudeBinaryPath: null,
    notchEnabled: true,
    notchOffset: null,
  },
};

const noUpdate: UseUpdateResult = {
  status: null,
  checking: false,
  install: { kind: "idle" },
  blocked: null,
  available: false,
  check: async () => {},
  startInstall: async () => {},
};

function notchStatus(extra: Partial<NotchStatus> = {}): NotchStatus {
  return {
    supported: true,
    enabled: true,
    active: true,
    reason: null,
    shape: "curved",
    offset: null,
    mode: "collapsed",
    ...extra,
  };
}

async function mount(update = vi.fn().mockResolvedValue(confirmed), notchEnabled = true) {
  const settings = { ...confirmed.settings, notchEnabled };
  const runtime: UseSettingsResult = {
    snapshot: { ...confirmed, settings },
    settings,
    live: true,
    loading: false,
    error: null,
    update,
    snooze: vi.fn(),
    resume: vi.fn(),
  };
  render(
    <SettingsScreen {...settingsProps()} runtime={runtime} theme="system" onThemeChange={vi.fn()} themeError={null} update={noUpdate} />,
  );
  await act(async () => {});
  return update;
}

describe("SettingsScreen: the widget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = { data: notchStatus(), live: true };
    mocks.onStatus = null;
    mocks.quitApp.mockResolvedValue(undefined);
  });

  it("has a widget switch under On your screen that sends only notchEnabled", async () => {
    const update = await mount();

    const toggle = screen.getByRole("switch", { name: "Widget on the screen edge" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle.closest("section")).toContainElement(screen.getByRole("heading", { name: "On your screen" }));
    fireEvent.click(toggle);

    expect(update).toHaveBeenCalledWith({ notchEnabled: false });
  });

  it("turns it back on with notchEnabled: true", async () => {
    const update = await mount(undefined, false);

    fireEvent.click(screen.getByRole("switch", { name: "Widget on the screen edge" }));

    expect(update).toHaveBeenCalledWith({ notchEnabled: true });
  });

  it("says the widget is not available on Wayland", async () => {
    mocks.status = {
      data: notchStatus({ supported: false, active: false, reason: "wayland" }),
      live: true,
    };
    await mount();

    expect(screen.getByText("This desktop can't show the widget, so CC Logins is an icon near the clock.")).toBeInTheDocument();
    expect(screen.queryByText(/couldn't be shown/)).not.toBeInTheDocument();
  });

  it("says so when the notch is on but could not be shown", async () => {
    mocks.status = { data: notchStatus({ active: false, reason: "showFailed" }), live: true };
    await mount();

    expect(screen.getByText("The widget couldn't be shown, so CC Logins is an icon near the clock for now.")).toBeInTheDocument();
  });

  it("says nothing when the notch is showing, or turned off on purpose", async () => {
    await mount();
    expect(screen.queryByText(/so CC Logins is an icon near the clock/)).not.toBeInTheDocument();

    await act(async () => {
      mocks.onStatus?.(notchStatus({ enabled: false, active: false, reason: "disabled" }));
    });
    expect(screen.queryByText(/so CC Logins is an icon near the clock/)).not.toBeInTheDocument();
  });

  it("follows status changes from the backend", async () => {
    await mount();

    await act(async () => {
      mocks.onStatus?.(notchStatus({ active: false, reason: "offscreen" }));
    });
    expect(screen.getByText("The widget couldn't be shown, so CC Logins is an icon near the clock for now.")).toBeInTheDocument();

    await act(async () => {
      mocks.onStatus?.(notchStatus());
    });
    expect(screen.queryByText(/so CC Logins is an icon near the clock/)).not.toBeInTheDocument();
  });

  it("does not claim a failure for sample data (no backend)", async () => {
    mocks.status = { data: notchStatus({ active: false }), live: false };
    await mount();

    expect(screen.queryByText(/so CC Logins is an icon near the clock/)).not.toBeInTheDocument();
  });

  it("never says tray or notch, which only a developer would know", async () => {
    await mount();

    expect(screen.getByText(/^Open when I sign in to /)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\b(tray|notch)\b/i);
  });

  it("moves the widget with the arrow keys and saves only its place", async () => {
    const update = await mount();
    const tab = screen.getByRole("slider", { name: "Widget position on the screen edge" });
    expect(tab).toHaveAttribute("aria-valuenow", "50");

    fireEvent.keyDown(tab, { key: "PageDown" });
    expect(update).toHaveBeenLastCalledWith({ notchOffset: 0.6 });
    fireEvent.keyDown(tab, { key: "Home" });
    expect(update).toHaveBeenLastCalledWith({ notchOffset: 0 });
    expect(tab).toHaveAttribute("aria-valuetext", "Top");
  });

  it("has a Quit CC Logins button in About that calls quitApp", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: "Quit CC Logins" }));

    expect(mocks.quitApp).toHaveBeenCalledTimes(1);
  });
});
