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
    <SettingsScreen runtime={runtime} theme="system" onThemeChange={vi.fn()} themeError={null} update={noUpdate} />,
  );
  await act(async () => {});
  return update;
}

describe("SettingsScreen: the notch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = { data: notchStatus(), live: true };
    mocks.onStatus = null;
    mocks.quitApp.mockResolvedValue(undefined);
  });

  it("has a Show the notch toggle in the Display group that sends only notchEnabled", async () => {
    const update = await mount();

    const toggle = screen.getByRole("switch", { name: "Show the notch" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle.closest("section")).toHaveAccessibleName("Display");
    fireEvent.click(toggle);

    expect(update).toHaveBeenCalledWith({ notchEnabled: false });
  });

  it("turns it back on with notchEnabled: true", async () => {
    const update = await mount(undefined, false);

    fireEvent.click(screen.getByRole("switch", { name: "Show the notch" }));

    expect(update).toHaveBeenCalledWith({ notchEnabled: true });
  });

  it("says the notch is not available on Wayland", async () => {
    mocks.status = {
      data: notchStatus({ supported: false, active: false, reason: "wayland" }),
      live: true,
    };
    await mount();

    expect(screen.getByText("Not available on Wayland; using the tray icon.")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't show the notch/)).not.toBeInTheDocument();
  });

  it("says so when the notch is on but could not be shown", async () => {
    mocks.status = { data: notchStatus({ active: false, reason: "showFailed" }), live: true };
    await mount();

    expect(screen.getByText("Couldn't show the notch; using the tray icon.")).toBeInTheDocument();
  });

  it("says nothing when the notch is showing, or turned off on purpose", async () => {
    await mount();
    expect(screen.queryByText(/using the tray icon/)).not.toBeInTheDocument();

    await act(async () => {
      mocks.onStatus?.(notchStatus({ enabled: false, active: false, reason: "disabled" }));
    });
    expect(screen.queryByText(/using the tray icon/)).not.toBeInTheDocument();
  });

  it("follows status changes from the backend", async () => {
    await mount();

    await act(async () => {
      mocks.onStatus?.(notchStatus({ active: false, reason: "offscreen" }));
    });
    expect(screen.getByText("Couldn't show the notch; using the tray icon.")).toBeInTheDocument();

    await act(async () => {
      mocks.onStatus?.(notchStatus());
    });
    expect(screen.queryByText(/using the tray icon/)).not.toBeInTheDocument();
  });

  it("does not claim a failure for sample data (no backend)", async () => {
    mocks.status = { data: notchStatus({ active: false }), live: false };
    await mount();

    expect(screen.queryByText(/using the tray icon/)).not.toBeInTheDocument();
  });

  it("words the startup option without the tray", async () => {
    await mount();

    expect(screen.getByText("Start CC Logins when you sign in to this computer.")).toBeInTheDocument();
    expect(screen.queryByText(/in the tray/)).not.toBeInTheDocument();
  });

  it("has a Quit CC Logins button in About that calls quitApp", async () => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: "Quit CC Logins" }));

    expect(mocks.quitApp).toHaveBeenCalledTimes(1);
  });
});
