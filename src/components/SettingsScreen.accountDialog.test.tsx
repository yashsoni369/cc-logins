import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountDialogStatus, Settings, SettingsSnapshot } from "@/types";

const mocks = vi.hoisted(() => ({
  status: null as null | { data: unknown; live: boolean },
  /** When set, the read waits for this instead of answering at once. */
  read: null as null | (() => Promise<unknown>),
  statusCalls: vi.fn(),
  order: [] as string[],
  handlers: [] as Array<(status: unknown) => void>,
  retry: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  accountDialogStatus: async () => {
    mocks.order.push("read");
    mocks.statusCalls();
    return mocks.read ? mocks.read() : mocks.status;
  },
  onAccountDialogStatus: async (handler: (status: unknown) => void) => {
    mocks.order.push("subscribe");
    mocks.handlers.push(handler);
    return () => {
      const at = mocks.handlers.indexOf(handler);
      if (at >= 0) mocks.handlers.splice(at, 1);
    };
  },
  retryAccountDialog: () => mocks.retry(),
}));

import SettingsScreen from "@/components/SettingsScreen";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseUpdateResult } from "@/lib/useUpdate";

const SWITCH = "Skip Claude Code's session belongs to another account prompt";
const NOTE = "Continuing a session under another account shares its conversation history with that account.";
const PATH = "/home/u/.claude/settings.json";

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
    preferenceRevision: 1,
    path: PATH,
    state: "applied",
    detail: null,
    userValue: null,
    removalPending: false,
    claudeVersion: { state: "known", value: "2.1.340", tooOld: false },
    ...extra,
  };
}

let unmountLast: () => void = () => {};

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
  const view = render(
    <SettingsScreen runtime={runtime} theme="system" onThemeChange={vi.fn()} themeError={null} update={noUpdate} />,
  );
  unmountLast = view.unmount;
  await act(async () => {});
  return update;
}

/** What the backend does when the status changes. */
async function emit(next: AccountDialogStatus) {
  await act(async () => {
    for (const handler of [...mocks.handlers]) handler(next);
  });
}

describe("SettingsScreen: skipping Claude Code's account prompt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.status = { data: status(), live: true };
    mocks.read = null;
    mocks.order.length = 0;
    mocks.handlers.length = 0;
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

  // -- following the backend ------------------------------------------------------

  it("subscribes to the status before it reads it", async () => {
    await mount();
    expect(mocks.order.slice(0, 2)).toEqual(["subscribe", "read"]);
    expect(mocks.statusCalls).toHaveBeenCalledTimes(1);
  });

  it("stops listening when it unmounts", async () => {
    await mount();
    expect(mocks.handlers).toHaveLength(1);
    unmountLast();
    expect(mocks.handlers).toHaveLength(0);
  });

  it("does not read again after a save: the result arrives as an event", async () => {
    await mount();
    expect(mocks.statusCalls).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("switch", { name: SWITCH }));
    await act(async () => {});
    expect(mocks.statusCalls).toHaveBeenCalledTimes(1);
    await emit(status({ enabled: false, state: "off" }));
    expect(screen.queryByText(`Set in ${PATH}`)).toBeNull();
  });

  it("shows a warning that arrives after a pending result, without remounting", async () => {
    mocks.status = { data: status({ state: "pending", claudeVersion: { state: "pending", value: null, tooOld: false } }), live: true };
    await mount();
    expect(screen.queryByText(/isn't valid JSON/)).toBeNull();
    expect(screen.queryByText(/Set in/)).toBeNull();

    await emit(status({ state: "invalid" }));
    expect(screen.getByText(`Not changed: ${PATH} isn't valid JSON`)).toBeTruthy();

    await emit(status({ state: "applied", claudeVersion: { state: "known", value: "2.1.336", tooOld: true } }));
    expect(screen.queryByText(/isn't valid JSON/)).toBeNull();
    expect(screen.getByText(`Set in ${PATH}`)).toBeTruthy();
    expect(screen.getByText(/needs Claude Code 2\.1\.337\+ for this to take effect/)).toBeTruthy();
  });

  it("keeps a status that came by event when an older read answers later", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.read = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    await mount();
    await emit(status({ state: "invalid" }));
    expect(screen.getByText(`Not changed: ${PATH} isn't valid JSON`)).toBeTruthy();

    await act(async () => {
      finish({ data: status({ state: "pending" }), live: true });
    });
    expect(screen.getByText(`Not changed: ${PATH} isn't valid JSON`)).toBeTruthy();
  });

  // -- what it says ------------------------------------------------------------------

  it("says where it was set when it landed", async () => {
    await mount();
    expect(screen.getByText(`Set in ${PATH}`)).toBeTruthy();
  });

  it("says nothing while no result for the current setting is there yet", async () => {
    mocks.status = { data: status({ state: "pending", claudeVersion: { state: "pending", value: null, tooOld: false } }), live: true };
    await mount();
    expect(screen.queryByText(/Set in|Not changed|Couldn.t|Claude Code version unknown|Left as you set it/)).toBeNull();
  });

  it("says a value the user set was left alone, without quoting it", async () => {
    mocks.status = { data: status({ state: "userValue", userValue: "off" }), live: true };
    await mount();
    expect(screen.getByText("Left as you set it (off)")).toBeTruthy();
  });

  it("says a value of any other kind was left alone, without quoting it", async () => {
    mocks.status = { data: status({ state: "userValue", userValue: "other" }), live: true };
    await mount();
    expect(screen.getByText("Left as you set it")).toBeTruthy();
  });

  it("warns that a file that is not valid JSON was not changed", async () => {
    mocks.status = { data: status({ state: "invalid" }), live: true };
    await mount();
    expect(screen.getByText(`Not changed: ${PATH} isn't valid JSON`)).toBeTruthy();
  });

  it("says a valid file of a shape it does not edit is not the same as invalid JSON", async () => {
    mocks.status = { data: status({ state: "unsupported" }), live: true };
    await mount();
    expect(screen.getByText(`Not changed: ${PATH} has a shape this app doesn't edit`)).toBeTruthy();
    expect(screen.queryByText(/isn't valid JSON/)).toBeNull();
  });

  it("still warns about an unreadable file while the setting is off", async () => {
    mocks.status = { data: status({ enabled: false, state: "invalid" }), live: true };
    await mount({ skipAccountDialog: false });
    expect(screen.getByText(`Not changed: ${PATH} isn't valid JSON`)).toBeTruthy();
  });

  it("reports a write that failed, with the reason", async () => {
    mocks.status = { data: status({ state: "error", detail: "couldn't write settings.json" }), live: true };
    await mount();
    expect(screen.getByText(`Couldn't change ${PATH}: couldn't write settings.json`)).toBeTruthy();
  });

  it("warns that an old Claude Code needs 2.1.337 or later, and still says it was set", async () => {
    mocks.status = {
      data: status({ claudeVersion: { state: "known", value: "2.1.336", tooOld: true } }),
      live: true,
    };
    await mount();
    expect(screen.getByText(/needs Claude Code 2\.1\.337\+ for this to take effect/)).toBeTruthy();
    expect(screen.getByText(/Claude Code 2\.1\.336 is installed/)).toBeTruthy();
    expect(screen.getByText(`Set in ${PATH}`)).toBeTruthy();
  });

  it("says when the Claude Code version is unknown, and does not call it too old", async () => {
    mocks.status = { data: status({ claudeVersion: { state: "unknown", value: null, tooOld: false } }), live: true };
    await mount();
    expect(screen.getByText("Claude Code version unknown")).toBeTruthy();
    expect(screen.queryByText(/needs Claude Code/)).toBeNull();
    expect(screen.getByText(`Set in ${PATH}`)).toBeTruthy();
  });

  it("does not warn about the version while it is still being asked", async () => {
    mocks.status = { data: status({ claudeVersion: { state: "pending", value: null, tooOld: false } }), live: true };
    await mount();
    expect(screen.queryByText(/needs Claude Code|Claude Code version unknown/)).toBeNull();
  });

  it("does not talk about the version while the setting is off", async () => {
    mocks.status = {
      data: status({ state: "off", claudeVersion: { state: "known", value: "2.1.336", tooOld: true } }),
      live: true,
    };
    await mount({ skipAccountDialog: false });
    expect(screen.queryByText(/needs Claude Code/)).toBeNull();
  });

  // -- an off that could not finish --------------------------------------------------

  it("says when turning it off has not finished, with a Retry that asks again", async () => {
    mocks.status = {
      data: status({ enabled: false, state: "busy", detail: "another CC Logins operation is still running", removalPending: true }),
      live: true,
    };
    mocks.retry.mockResolvedValue(status({ enabled: false, state: "off" }));
    await mount({ skipAccountDialog: false });
    expect(screen.getByText("Couldn't remove the setting yet")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(mocks.retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Couldn't remove the setting yet")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("shows no Retry while the setting is on, or when nothing is left to remove", async () => {
    await mount();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await emit(status({ removalPending: true }));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("shows the pending removal when the result arrives after the setting was turned off", async () => {
    mocks.status = { data: status({ enabled: false, state: "off" }), live: true };
    await mount({ skipAccountDialog: false });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await emit(status({ enabled: false, state: "error", detail: "settings.json was changed, but the change couldn't be confirmed on disk", removalPending: true }));
    expect(screen.getByText("Couldn't remove the setting yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  // -- the rest ----------------------------------------------------------------------

  it("says nothing extra with no backend", async () => {
    mocks.status = { data: null, live: false };
    await mount();
    expect(screen.queryByText(/Set in /)).toBeNull();
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it("no longer claims the login is the only thing the app touches", async () => {
    await mount();
    expect(screen.queryByText(/the only thing anything else here touches/)).toBeNull();
  });

  it("says in a sentence of its own that CC Logins also adds one setting", async () => {
    await mount();
    expect(screen.getByText(/Switching installs the chosen login into Claude Code.s official location\./)).toBeTruthy();
    expect(screen.getByText(/When .Skip Claude Code.s prompt. below is on, CC Logins also adds one setting to\s+Claude Code.s settings\.json\./)).toBeTruthy();
    // The switch itself is not said to write the file.
    expect(screen.queryByText(/Switching installs[^.]*one setting/)).toBeNull();
  });
});
