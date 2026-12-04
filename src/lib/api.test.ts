import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { describe, expect, it, vi } from "vitest";

import {
  claudeBinaryStatus,
  DEFAULT_SETTINGS,
  getDaemonStatus,
  getNotchStatus,
  getSettingsSnapshot,
  IpcError,
  notchCommitOffset,
  notchDragEnd,
  notchDragMove,
  notchDragStart,
  notchNudge,
  notchSetMode,
  notchShowMenu,
  onDaemonStatusUpdated,
  onNavigate,
  onNotchPointer,
  onNotchStatus,
  onSettingsUpdated,
  openMain,
  quitApp,
  reloginAccount,
  resumeAutoSwitch,
  snoozeAutoSwitch,
  updateSettings,
} from "@/lib/api";
import type { ClaudeBinaryStatus, DaemonStatus, SettingsSnapshot } from "@/types";
import type { NotchStatus } from "@/types";

const settingsSnapshot: SettingsSnapshot = {
  revision: 4,
  settings: {
    autoSwitchEnabled: true,
    autoSwitchPausedUntil: null,
    threshold: 80,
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

const daemonStatus: DaemonStatus = {
  revision: 7,
  policyRevision: 4,
  phase: { kind: "monitoring" },
  updatedAt: "2026-07-28T12:00:00Z",
};

const binaryStatus: ClaudeBinaryStatus = {
  found: true,
  path: "/opt/homebrew/bin/claude",
  source: "path",
  message: null,
};

describe("runtime IPC contracts", () => {
  it("hydrates revisioned settings and daemon status", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      if (command === "get_settings") return settingsSnapshot;
      if (command === "get_daemon_status") return daemonStatus;
      return undefined;
    });

    await expect(getSettingsSnapshot()).resolves.toEqual({ data: settingsSnapshot, live: true });
    await expect(getDaemonStatus()).resolves.toEqual({ data: daemonStatus, live: true });
    expect(calls.map(([command]) => command)).toEqual(["get_settings", "get_daemon_status"]);
  });

  it("resolves the claude binary status", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      if (command === "claude_binary_status") return binaryStatus;
      return undefined;
    });

    await expect(claudeBinaryStatus()).resolves.toEqual({ data: binaryStatus, live: true });
    expect(calls).toEqual([["claude_binary_status", {}]]);
  });

  it("sends revisioned patches and specialized pause commands with exact arguments", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return settingsSnapshot;
    });

    await updateSettings(4, { threshold: 81 });
    await updateSettings(4, { claudeBinaryPath: null });
    await snoozeAutoSwitch(3600);
    await resumeAutoSwitch();

    expect(calls).toEqual([
      [
        "update_settings",
        { input: { expectedRevision: 4, patch: { threshold: 81 } } },
      ],
      [
        "update_settings",
        { input: { expectedRevision: 4, patch: { claudeBinaryPath: null } } },
      ],
      ["snooze_auto_switch", { input: { durationSeconds: 3600 } }],
      ["resume_auto_switch", {}],
    ]);
  });

  it("re-authenticates the selected existing account", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return { schemaVersion: 1, environments: [] };
    });

    await reloginAccount(7);

    expect(calls).toEqual([["relogin_account", { accountNumber: 7 }]]);
  });

  it("preserves structural settings conflict detail", async () => {
    mockIPC(() => {
      throw {
        kind: "settingsConflict",
        detail: { expectedRevision: 3, actualRevision: 4 },
      };
    });

    const error = await updateSettings(3, { graceSeconds: 10 }).catch((reason) => reason);

    expect(error).toBeInstanceOf(IpcError);
    expect(error).toMatchObject({
      kind: "settingsConflict",
      expectedRevision: 3,
      actualRevision: 4,
    });
  });

  it("subscribes to global runtime events and unlistens cleanly", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const settingsHandler = vi.fn();
    const daemonHandler = vi.fn();
    const unlistenSettings = await onSettingsUpdated(settingsHandler);
    const unlistenDaemon = await onDaemonStatusUpdated(daemonHandler);

    await emit("settings://updated", settingsSnapshot);
    await emit("daemon://status", daemonStatus);
    expect(settingsHandler).toHaveBeenCalledWith(settingsSnapshot);
    expect(daemonHandler).toHaveBeenCalledWith(daemonStatus);

    unlistenSettings();
    unlistenDaemon();
    await emit("settings://updated", { ...settingsSnapshot, revision: 5 });
    await emit("daemon://status", { ...daemonStatus, revision: 8 });
    expect(settingsHandler).toHaveBeenCalledTimes(1);
    expect(daemonHandler).toHaveBeenCalledTimes(1);
  });
});

const notchStatus: NotchStatus = {
  supported: true,
  enabled: true,
  active: true,
  reason: null,
  shape: "curved",
  offset: 0.25,
  mode: "peek",
};

/** What a plain browser looks like: no Tauri runtime at all. */
function withoutBackend() {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
}

describe("notch IPC contracts", () => {
  it("sends each notch command with camelCase arguments", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      if (command === "notch_drag_move" || command === "notch_nudge") return 0.4;
      if (command.startsWith("notch_") && command !== "notch_show_menu") return notchStatus;
      return undefined;
    });

    await expect(getNotchStatus()).resolves.toEqual({ data: notchStatus, live: true });
    await expect(notchSetMode("expanded", 412)).resolves.toEqual(notchStatus);
    await notchDragStart();
    await expect(notchDragMove()).resolves.toBe(0.4);
    await expect(notchDragEnd()).resolves.toEqual(notchStatus);
    await expect(notchNudge("pageDown")).resolves.toBe(0.4);
    await expect(notchCommitOffset()).resolves.toEqual(notchStatus);
    await notchShowMenu(12, 34);
    await notchShowMenu();
    await openMain("settings");
    await openMain();
    await quitApp();

    expect(calls).toEqual([
      ["notch_status", {}],
      ["notch_set_mode", { mode: "expanded", contentHeight: 412 }],
      ["notch_drag_start", {}],
      ["notch_drag_move", {}],
      ["notch_drag_end", {}],
      ["notch_nudge", { step: "pageDown" }],
      ["notch_commit_offset", {}],
      ["notch_show_menu", { x: 12, y: 34 }],
      ["notch_show_menu", { x: undefined, y: undefined }],
      ["open_main", { view: "settings" }],
      ["open_main", { view: undefined }],
      ["quit_app", {}],
    ]);
  });

  it("keeps the last height when a mode change gives none", async () => {
    const calls: Array<[string, unknown]> = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return notchStatus;
    });

    await notchSetMode("collapsed");

    expect(calls).toEqual([["notch_set_mode", { mode: "collapsed", contentHeight: 0 }]]);
  });

  it("rejects with a tagged error when a notch command fails", async () => {
    mockIPC(() => {
      throw { kind: "internal", detail: "the notch window does not exist" };
    });

    const error = await notchSetMode("peek", 100).catch((reason) => reason);

    expect(error).toBeInstanceOf(IpcError);
    expect(error).toMatchObject({ kind: "internal", detail: "the notch window does not exist" });
  });

  it("subscribes to the notch and navigation events and unlistens cleanly", async () => {
    mockIPC(() => undefined, { shouldMockEvents: true });
    const status = vi.fn();
    const pointer = vi.fn();
    const navigate = vi.fn();
    const offStatus = await onNotchStatus(status);
    const offPointer = await onNotchPointer(pointer);
    const offNavigate = await onNavigate(navigate);

    await emit("notch://status", notchStatus);
    await emit("notch://pointer", { inside: true });
    await emit("app://navigate", { view: "settings" });
    expect(status).toHaveBeenCalledWith(notchStatus);
    expect(pointer).toHaveBeenCalledWith({ inside: true });
    expect(navigate).toHaveBeenCalledWith({ view: "settings" });

    offStatus();
    offPointer();
    offNavigate();
    await emit("notch://status", { ...notchStatus, active: false });
    await emit("notch://pointer", { inside: false });
    await emit("app://navigate", { view: "home" });
    expect(status).toHaveBeenCalledTimes(1);
    expect(pointer).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("defaults the two notch settings to on and centred, like the backend", () => {
    expect(DEFAULT_SETTINGS.notchEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.notchOffset).toBeNull();
  });

  it("answers with sample values and does nothing without a backend", async () => {
    withoutBackend();
    const handlers = [vi.fn(), vi.fn(), vi.fn()];

    const sample = await getNotchStatus();
    expect(sample.live).toBe(false);
    expect(sample.data).toEqual({
      supported: true,
      enabled: true,
      active: false,
      reason: null,
      shape: "curved",
      offset: null,
      mode: "collapsed",
    });
    await expect(notchSetMode("expanded", 400)).resolves.toMatchObject({ mode: "expanded" });
    await expect(notchDragStart()).resolves.toBeUndefined();
    await expect(notchDragMove()).resolves.toBe(0.5);
    await expect(notchDragEnd()).resolves.toMatchObject({ offset: null });
    await expect(notchNudge("up")).resolves.toBe(0.5);
    await expect(notchCommitOffset()).resolves.toMatchObject({ offset: null });
    await expect(notchShowMenu(1, 2)).resolves.toBeUndefined();
    await expect(openMain("home")).resolves.toBeUndefined();
    await expect(quitApp()).resolves.toBeUndefined();

    const offs = await Promise.all([
      onNotchStatus(handlers[0]!),
      onNotchPointer(handlers[1]!),
      onNavigate(handlers[2]!),
    ]);
    for (const off of offs) expect(off).toBeTypeOf("function");
    for (const handler of handlers) expect(handler).not.toHaveBeenCalled();
  });
});
