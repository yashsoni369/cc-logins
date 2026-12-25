import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import FirstRunScreen from "@/components/FirstRunScreen";
import { emptyOutlook } from "@/test/outlook";
import type { Account } from "@/types";

/*
 * The bug this file exists for: someone signed in to Claude Code opened the
 * app and was told "No accounts yet", which reads as "you have no Claude
 * account". The one-click way in has to come first unless there is surely none.
 */
const USE_THIS = "Use this one";

function show(over: Partial<Parameters<typeof FirstRunScreen>[0]> = {}) {
  const props = {
    accounts: [] as Account[],
    outlook: emptyOutlook(),
    auto: false,
    onAction: vi.fn(),
    onUseKey: vi.fn(),
    onDone: vi.fn(),
    pending: null,
    error: null,
    ...over,
  };
  return { ...render(<FirstRunScreen {...props} />), props };
}
const account = (number: number, active = false): Account => ({
  number,
  email: `a${number}@example.com`,
  active,
  usageStatus: "ok",
  usage: { fiveHour: { pct: 20 } },
});

describe("FirstRunScreen, before the first account", () => {
  it("never claims the user has no Claude account", () => {
    show({ loginPresent: false });
    expect(screen.queryByText(/no accounts/i)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Never get stopped halfway" })).toBeInTheDocument();
  });

  it("says so when a sign-in was found, and uses it in one click", () => {
    const { props } = show({ loginPresent: true });

    expect(screen.getByText("Found in Claude Code. No new sign-in needed.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: USE_THIS }));
    expect(props.onAction).toHaveBeenCalledWith("addCurrent");
  });

  // macOS can't be asked without a system prompt, so "couldn't tell" must act like "maybe".
  it("treats an undetermined probe as possibly signed in, not as no", () => {
    show({ loginPresent: undefined });

    expect(screen.queryByText(/Found in Claude Code/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: USE_THIS })).toHaveClass("p");
  });

  it("leads with signing in only when there is definitely no sign-in", () => {
    const { props } = show({ loginPresent: false });

    expect(screen.queryByRole("button", { name: USE_THIS })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(props.onAction).toHaveBeenCalledWith("signIn");
  });

  it("offers signing in and a key in every state", () => {
    for (const loginPresent of [true, false, undefined]) {
      const { unmount, props } = show({ loginPresent });
      expect(screen.getByRole("button", { name: /^Sign in/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Use a key instead" }));
      expect(props.onUseKey).toHaveBeenCalledTimes(1);
      unmount();
    }
  });

  it("shows no made-up account, whatever it detected", () => {
    show({ loginPresent: true });
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();
  });

  it("does not claim the sign-in is the only thing it changes for Claude Code", () => {
    const { container } = show();
    expect(container.textContent).not.toMatch(/only file/);
    expect(container.textContent).toMatch(/adds one setting to Claude Code's settings file/);
  });

  it("waits for the action in flight and shows what went wrong", () => {
    show({ loginPresent: true, pending: "addCurrent", error: "Another app is using your accounts right now." });
    expect(screen.getByRole("button", { name: "Adding…" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Another app is using your accounts right now.");
  });
});

describe("FirstRunScreen, after the first account", () => {
  it("asks for a second account, then for auto-switch, then lets you go", () => {
    const second = show({ accounts: [account(1, true)] });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(second.props.onAction).toHaveBeenCalledWith("signIn");
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(second.props.onDone).toHaveBeenCalledTimes(1);
    second.unmount();

    const third = show({ accounts: [account(1, true), account(2)] });
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    expect(third.props.onAction).toHaveBeenCalledWith("autoOn");
    third.unmount();

    const done = show({ accounts: [account(1, true), account(2)], auto: true });
    expect(screen.getByRole("heading", { name: "You're set" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to Home" }));
    expect(done.props.onDone).toHaveBeenCalledTimes(1);
  });
});
