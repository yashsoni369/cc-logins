import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NotchStatus, SettingsSnapshot } from "@/types";

const mocks = vi.hoisted(() => ({
  status: null as null | { data: unknown; live: boolean },
  onStatus: null as null | ((status: unknown) => void),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  getNotchStatus: async () => mocks.status,
  onNotchStatus: async (handler: (status: unknown) => void) => {
    mocks.onStatus = handler;
    return () => {};
  },
}));

import SettingsScreen from "@/components/SettingsScreen";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseUpdateResult } from "@/lib/useUpdate";

const settings: SettingsSnapshot["settings"] = {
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

function status(extra: Partial<NotchStatus>): NotchStatus {
  return {
    supported: true,
    enabled: true,
    active: false,
    reason: null,
    shape: "curved",
    offset: null,
    mode: "collapsed",
    ...extra,
  };
}

async function mount() {
  const runtime: UseSettingsResult = {
    snapshot: { revision: 1, settings },
    settings,
    live: true,
    loading: false,
    error: null,
    update: vi.fn(),
    snooze: vi.fn(),
    resume: vi.fn(),
  };
  render(
    <SettingsScreen runtime={runtime} theme="system" onThemeChange={vi.fn()} themeError={null} update={noUpdate} />,
  );
  await act(async () => {});
}

describe("SettingsScreen: the notch while it starts", () => {
  beforeEach(() => {
    mocks.onStatus = null;
  });

  it("does not report a failure while the notch is enabled but not up yet and has no reason", async () => {
    mocks.status = { data: status({}), live: true };
    await mount();

    expect(screen.queryByText(/Couldn't show the notch/)).not.toBeInTheDocument();
  });

  it("reports the failure once a reason arrives, and clears it when the notch is up", async () => {
    mocks.status = { data: status({}), live: true };
    await mount();

    await act(async () => {
      mocks.onStatus?.(status({ reason: "showFailed" }));
    });
    expect(screen.getByText("Couldn't show the notch; using the tray icon.")).toBeInTheDocument();

    await act(async () => {
      mocks.onStatus?.(status({ active: true }));
    });
    expect(screen.queryByText(/Couldn't show the notch/)).not.toBeInTheDocument();
  });

  it("says the tray comes back when the notch can't be shown", async () => {
    mocks.status = { data: status({ active: true }), live: true };
    await mount();

    expect(
      screen.getByText(/tray icon is hidden while the notch is showing, and comes back if it can't be shown/),
    ).toBeInTheDocument();
  });
});
