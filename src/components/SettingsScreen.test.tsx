import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import SettingsScreen from "@/components/SettingsScreen";
import { settingsProps } from "@/test/settingsProps";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseUpdateResult } from "@/lib/useUpdate";
import type { SettingsSnapshot } from "@/types";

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

function owner(update: UseSettingsResult["update"], claudeBinaryPath: string | null = null): UseSettingsResult {
  const settings = { ...confirmed.settings, claudeBinaryPath };
  return {
    snapshot: { ...confirmed, settings },
    settings,
    live: true,
    loading: false,
    error: null,
    update,
    snooze: vi.fn(),
    resume: vi.fn(),
  };
}

/** No update found, nothing in flight — the update row must not affect these assertions. */
const noUpdate: UseUpdateResult = {
  status: null,
  checking: false,
  install: { kind: "idle" },
  blocked: null,
  available: false,
  check: async () => {},
  startInstall: async () => {},
};

describe("SettingsScreen", () => {
  function show(settings: Partial<SettingsSnapshot["settings"]> = {}, props: Partial<ReturnType<typeof settingsProps>> = {}) {
    const update = vi.fn().mockResolvedValue(confirmed);
    const runtime = owner(update);
    render(
      <SettingsScreen
        {...settingsProps()}
        {...props}
        runtime={{ ...runtime, settings: { ...confirmed.settings, ...settings } }}
        theme="system"
        onThemeChange={vi.fn()}
        themeError={null}
        update={noUpdate}
      />,
    );
    return update;
  }
  const pick = (group: string, option: string) =>
    fireEvent.click(within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name: option }));

  it("hands the auto-switch toggle to App, which owns it, instead of saving it twice", () => {
    const onAutoSwitch = vi.fn();
    const update = show({}, { onAutoSwitch });

    fireEvent.click(screen.getByRole("switch", { name: "Auto-switch" }));

    expect(onAutoSwitch).toHaveBeenCalledWith(true);
    expect(update).not.toHaveBeenCalled();
  });

  it("does not let auto-switch be turned on while a switch is stuck halfway", () => {
    const onAutoSwitch = vi.fn();
    show({}, { onAutoSwitch, recoveryBlocked: true });

    fireEvent.click(screen.getByRole("switch", { name: "Auto-switch" }));

    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("saves the switch line once dragging stops, and keeps it between 50% and 99%", async () => {
    vi.useFakeTimers();
    try {
      const update = show({ autoSwitchEnabled: true });
      const line = screen.getByRole("slider", { name: "Switch when this much is used" });

      fireEvent.change(line, { target: { value: "70" } });
      fireEvent.change(line, { target: { value: "81" } });
      expect(update).not.toHaveBeenCalled();
      expect(screen.getByText("Switch at 81%")).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTime(400));
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith({ threshold: 81 });

      fireEvent.change(line, { target: { value: "12" } });
      await act(async () => vi.advanceTimersByTime(400));
      expect(update).toHaveBeenLastCalledWith({ threshold: 50 });
      fireEvent.change(line, { target: { value: "100" } });
      await act(async () => vi.advanceTimersByTime(400));
      expect(update).toHaveBeenLastCalledWith({ threshold: 99 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a time format choice and saves it as a single field", () => {
    const update = show();
    // Scoped: Colours has its own "Same as my computer", checked too.
    const group = within(screen.getByRole("radiogroup", { name: "Time" }));
    expect(group.getByRole("radio", { name: "Same as my computer", checked: true })).toBeInTheDocument();

    fireEvent.click(group.getByRole("radio", { name: "14:10" }));
    expect(update).toHaveBeenCalledWith({ clockFormat: "24h" });
  });

  it("saves each alert as a single field", () => {
    const update = show();

    fireEvent.click(screen.getByRole("switch", { name: "Tell me when: A sign-in is about to end" }));
    expect(update).toHaveBeenLastCalledWith({ notifyOnExpiry: true });
    fireEvent.click(screen.getByRole("switch", { name: "Tell me when: Auto-switch changed the account" }));
    expect(update).toHaveBeenLastCalledWith({ notifyOnSwitch: false });
    fireEvent.click(screen.getByRole("switch", { name: "Tell me when: Everything is empty" }));
    expect(update).toHaveBeenLastCalledWith({ notifyOnExhausted: false });
  });

  it("saves history, cooldown, warning, account choice and left-or-used as single fields", () => {
    const update = show({ autoSwitchEnabled: true });

    pick("Keep detailed history for", "30 days");
    expect(update).toHaveBeenLastCalledWith({ historyRetentionDays: 30 });
    pick("Then stay on it for at least", "1 hour");
    expect(update).toHaveBeenLastCalledWith({ cooldownSeconds: 3600 });
    pick("Warn me first", "No warning");
    expect(update).toHaveBeenLastCalledWith({ graceSeconds: 0 });
    fireEvent.click(screen.getByRole("radio", { name: /Resets soonest/ }));
    expect(update).toHaveBeenLastCalledWith({ strategy: "consume-first" });
    pick("Show me", "What's left");
    expect(update).toHaveBeenLastCalledWith({ displayMode: "left" });
    fireEvent.click(screen.getByRole("switch", { name: "I mostly use Fable" }));
    expect(update).toHaveBeenLastCalledWith({ countFable: true });
  });

  it("reads the auto-switch rule back as one sentence", () => {
    show({ autoSwitchEnabled: true, threshold: 85 });
    expect(
      screen.getByText("When an account reaches 85%, switch to your least used account, with a 1-minute warning."),
    ).toBeInTheDocument();
  });

  it("says plainly that nothing moves by itself while auto-switch is off", () => {
    show();
    expect(screen.getByText("CC Logins only shows your numbers, and you choose when to switch.")).toBeInTheDocument();
    expect(screen.queryByRole("slider", { name: "Switch when this much is used" })).not.toBeInTheDocument();
  });

  it("says so when a change could not be saved", async () => {
    const update = show();
    update.mockRejectedValueOnce(new Error("disk full"));

    fireEvent.click(screen.getByRole("switch", { name: "I mostly use Fable" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save that. Try again.");
  });

  it("commits the trimmed claude binary path on blur", () => {
    const update = vi.fn().mockResolvedValue(confirmed);
    render(
      <SettingsScreen {...settingsProps()}
        runtime={owner(update)}
        theme="system"
        onThemeChange={vi.fn()}
        themeError={null}
        update={noUpdate}
      />,
    );

    const input = screen.getByLabelText("Where Claude Code is");
    fireEvent.change(input, { target: { value: "  /usr/local/bin/claude  " } });
    fireEvent.blur(input);

    expect(update).toHaveBeenCalledWith({ claudeBinaryPath: "/usr/local/bin/claude" });
  });

  it("enter commits and the following blur does not write again", () => {
    const update = vi.fn().mockResolvedValue(confirmed);
    render(
      <SettingsScreen {...settingsProps()}
        runtime={owner(update)}
        theme="system"
        onThemeChange={vi.fn()}
        themeError={null}
        update={noUpdate}
      />,
    );

    const input = screen.getByLabelText("Where Claude Code is");
    input.focus();
    fireEvent.change(input, { target: { value: "/usr/local/bin/claude" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ claudeBinaryPath: "/usr/local/bin/claude" });

    fireEvent.blur(input);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("an emptied field commits null to clear the override", () => {
    const update = vi.fn().mockResolvedValue(confirmed);
    render(
      <SettingsScreen {...settingsProps()}
        runtime={owner(update, "/usr/local/bin/claude")}
        theme="system"
        onThemeChange={vi.fn()}
        themeError={null}
        update={noUpdate}
      />,
    );

    const input = screen.getByLabelText("Where Claude Code is");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);

    expect(update).toHaveBeenCalledWith({ claudeBinaryPath: null });
  });

  it("an unchanged value does not write on blur", () => {
    const update = vi.fn().mockResolvedValue(confirmed);
    render(
      <SettingsScreen {...settingsProps()}
        runtime={owner(update, "/usr/local/bin/claude")}
        theme="system"
        onThemeChange={vi.fn()}
        themeError={null}
        update={noUpdate}
      />,
    );

    const input = screen.getByLabelText("Where Claude Code is");
    fireEvent.change(input, { target: { value: "  /usr/local/bin/claude  " } });
    fireEvent.blur(input);

    expect(update).not.toHaveBeenCalled();
  });

  it("escape abandons the draft without a write", () => {
    const update = vi.fn().mockResolvedValue(confirmed);
    render(
      <SettingsScreen {...settingsProps()}
        runtime={owner(update, "/usr/local/bin/claude")}
        theme="system"
        onThemeChange={vi.fn()}
        themeError={null}
        update={noUpdate}
      />,
    );

    const input = screen.getByLabelText("Where Claude Code is") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "/something/else" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);

    expect(update).not.toHaveBeenCalled();
    expect(input.value).toBe("/usr/local/bin/claude");
  });
});
