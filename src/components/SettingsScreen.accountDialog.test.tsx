import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountDialogStatus, Settings, SettingsSnapshot } from "@/types";

const mocks = vi.hoisted(() => ({
  status: null as null | { data: unknown; live: boolean },
  statusCalls: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  accountDialogStatus: async () => {
    mocks.statusCalls();
    return mocks.status;
  },
}));

import SettingsScreen from "@/components/SettingsScreen";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseUpdateResult } from "@/lib/useUpdate";

const SWITCH = "Skip Claude Code's session belongs to another account prompt";
const NOTE = "Continuing a session under another account shares its conversation history with that account.";

const base: Settings = {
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

function status(extra: Partial<AccountDialogStatus> = {}): AccountDialogStatus {
  return {
    enabled: true,
    path: "/home/u/.claude/settings.json",
    state: "applied",
    detail: null,
    claudeVersion: "2.1.340",
    versionTooOld: false,
    ...extra,
  };
}

async function mount(settingsExtra: Partial<Settings> = {}, update = vi.fn()) {
  const settings: Settings = { ...base, ...settingsExtra };
  const snapshot: SettingsSnapshot = { revision: 1, settings };
  update.mockResolvedValue(snapshot);
  const runtime: UseSettingsResult = {
    snapshot,
    settings,
    live: true,
    loading: false,
    error: null,
    update,
    snooze: vi.fn(),
    resume: vi.fn(),
  };
  render(<SettingsScreen runtime={runtime} theme="system" onThemeChange={vi.fn()} themeError={null} update={noUpdate} />);
  await act(async () => {});
  return update;
}

describe("SettingsScreen: skipping Claude Code's account prompt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = { data: status(), live: true };
  });

  it("is on by default, also when the backend sends no such field", async () => {
    await mount();
    expect(screen.getByRole("switch", { name: SWITCH }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows the title and the privacy note in full", async () => {
    await mount();
    expect(screen.getByText(/Skip Claude Code.s .session belongs to another account. prompt/)).toBeTruthy();
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it("is off when the setting says so", async () => {
    await mount({ skipAccountDialog: false });
    expect(screen.getByRole("switch", { name: SWITCH }).getAttribute("aria-checked")).toBe("false");
  });

  it("turns it off with a patch that carries only skipAccountDialog", async () => {
    const update = await mount();
    fireEvent.click(screen.getByRole("switch", { name: SWITCH }));
    await act(async () => {});
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ skipAccountDialog: false });
  });

  it("turns it back on with skipAccountDialog: true", async () => {
    const update = await mount({ skipAccountDialog: false });
    fireEvent.click(screen.getByRole("switch", { name: SWITCH }));
    await act(async () => {});
    expect(update).toHaveBeenCalledWith({ skipAccountDialog: true });
  });

  it("asks for the status again once the save has gone through", async () => {
    await mount();
    expect(mocks.statusCalls).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("switch", { name: SWITCH }));
    await act(async () => {});
    expect(mocks.statusCalls).toHaveBeenCalledTimes(2);
  });

  it("does not ask again when the save failed", async () => {
    const update = vi.fn();
    await mount({}, update);
    update.mockRejectedValue(new Error("nope"));
    fireEvent.click(screen.getByRole("switch", { name: SWITCH }));
    await act(async () => {});
    expect(mocks.statusCalls).toHaveBeenCalledTimes(1);
  });

  it("says where it was set when it landed", async () => {
    await mount();
    expect(screen.getByText("Set in /home/u/.claude/settings.json")).toBeTruthy();
  });

  it("says a value the user set was left alone", async () => {
    mocks.status = { data: status({ state: "userValue", detail: "0" }), live: true };
    await mount();
    expect(screen.getByText("Left as you set it (0)")).toBeTruthy();
  });

  it("warns that a file that is not valid JSON was not changed", async () => {
    mocks.status = { data: status({ state: "invalid", detail: "not valid JSON (x)" }), live: true };
    await mount();
    expect(screen.getByText("Not changed: /home/u/.claude/settings.json isn't valid JSON")).toBeTruthy();
  });

  it("still warns about an unreadable file while the setting is off", async () => {
    mocks.status = { data: status({ enabled: false, state: "invalid" }), live: true };
    await mount({ skipAccountDialog: false });
    expect(screen.getByText("Not changed: /home/u/.claude/settings.json isn't valid JSON")).toBeTruthy();
  });

  it("reports a write that failed, with the reason", async () => {
    mocks.status = { data: status({ state: "error", detail: "could not write settings.json: denied" }), live: true };
    await mount();
    expect(
      screen.getByText("Couldn't change /home/u/.claude/settings.json: could not write settings.json: denied"),
    ).toBeTruthy();
  });

  it("warns that an old Claude Code needs 2.1.337 or later, and still says it was set", async () => {
    mocks.status = { data: status({ claudeVersion: "2.1.336", versionTooOld: true }), live: true };
    await mount();
    expect(screen.getByText(/needs Claude Code 2\.1\.337\+ for this to take effect/)).toBeTruthy();
    expect(screen.getByText(/Claude Code 2\.1\.336 is installed/)).toBeTruthy();
    expect(screen.getByText("Set in /home/u/.claude/settings.json")).toBeTruthy();
  });

  it("does not warn about the version when it is new enough or unknown", async () => {
    mocks.status = { data: status({ claudeVersion: null, versionTooOld: false }), live: true };
    await mount();
    expect(screen.queryByText(/needs Claude Code/)).toBeNull();
  });

  it("does not warn about the version while the setting is off", async () => {
    mocks.status = { data: status({ state: "off", versionTooOld: true }), live: true };
    await mount({ skipAccountDialog: false });
    expect(screen.queryByText(/needs Claude Code/)).toBeNull();
  });

  it("says nothing extra with no backend", async () => {
    mocks.status = { data: null, live: false };
    await mount();
    expect(screen.queryByText(/Set in /)).toBeNull();
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it("no longer claims the login is the only thing the app touches", async () => {
    await mount();
    expect(screen.queryByText(/the only thing anything else here touches/)).toBeNull();
    expect(screen.getByText(/one setting in\s+Claude Code.s settings\.json/)).toBeTruthy();
  });
});
