import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Settings, Snapshot } from "@/types";

// The window and the commands are the real Tauri client over a mocked IPC bridge,
// so the popover's own `setSize` goes through the code it ships with.
const mocks = vi.hoisted(() => ({
  snapshot: null as Snapshot | null,
  loading: true,
}));

vi.mock("@/lib/useDaemonStatus", () => ({
  useDaemonStatus: () => ({ status: null, live: true, loading: false, error: null }),
}));
vi.mock("@/lib/useSnapshot", () => ({
  useSnapshot: () => ({
    snapshot: mocks.snapshot,
    live: true,
    loading: mocks.loading,
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock("@/lib/useSettings", () => ({
  useSettings: () => ({
    snapshot: null,
    settings: settingsFixture,
    live: true,
    loading: false,
    error: null,
    update: vi.fn(),
    snooze: vi.fn(),
    resume: vi.fn(),
  }),
}));
vi.mock("@/lib/useTheme", () => ({ useTheme: vi.fn() }));

import PopoverPanel from "@/components/PopoverPanel";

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

const loaded: Snapshot = {
  schemaVersion: 1,
  activeAccountNumber: 1,
  environments: [
    {
      id: "native",
      label: "Native",
      path: "",
      kind: "native",
      status: "live",
      accounts: [
        { number: 1, email: "a@example.com", alias: "Active", active: true, usageStatus: "ok", usage: { sevenDay: { pct: 20 } } },
        { number: 2, email: "b@example.com", alias: "Next", active: false, usageStatus: "ok", usage: { sevenDay: { pct: 10 } } },
      ],
    },
  ],
};

/** Observers the hook created: which element each watches, and whether it was let go. */
const observers: Array<{ node: Element | null; disconnected: boolean }> = [];

class FakeResizeObserver {
  private readonly record: { node: Element | null; disconnected: boolean } = { node: null, disconnected: false };
  constructor() {
    observers.push(this.record);
  }
  observe(node: Element) {
    this.record.node = node;
  }
  unobserve() {}
  disconnect() {
    this.record.disconnected = true;
  }
}

/** A popover is as tall as its text is long: any text that appears or goes changes the height. */
function fakeLayout() {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains("pop") ? 120 + (this.textContent?.length ?? 0) : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: 364, bottom: height, width: 364, height, toJSON: () => ({}) };
  });
}

/** The newest item: `Array.prototype.at` is newer than this project's TS target. */
function last<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}

/** The window calls are dynamic imports and promises: give them a moment to land. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));

/** Every height the popover asked its window to take, in order. */
const sizes: number[] = [];
const heights = () => sizes;

describe("the popover's window follows its content", () => {
  beforeEach(() => {
    observers.length = 0;
    sizes.length = 0;
    mocks.snapshot = null;
    mocks.loading = true;
    mockWindows("popover");
    mockIPC(
      (command, args) => {
        if (command === "plugin:window|set_size") {
          const value = JSON.parse(JSON.stringify((args as { value: unknown }).value)) as {
            Logical: { height: number };
          };
          sizes.push(value.Logical.height);
        }
        if (command === "switch_account") throw { kind: "busy" };
        return undefined;
      },
      { shouldMockEvents: true },
    );
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    fakeLayout();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resizes at once when the loading content is replaced by the loaded one", async () => {
    const { rerender } = render(<PopoverPanel />);
    await settle();
    const loadingHeight = last(heights());
    expect(loadingHeight).toBeDefined();

    mocks.snapshot = loaded;
    mocks.loading = false;
    rerender(<PopoverPanel />);
    await settle();

    expect(last(heights())).toBeGreaterThan(loadingHeight!);
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("watches the new root after loading gives way to data, and lets the old one go", async () => {
    const { rerender } = render(<PopoverPanel />);
    await settle();
    const first = last(observers)!;
    expect(first.node).toBe(document.querySelector(".pop"));
    const loadingRoot = first.node;

    mocks.snapshot = loaded;
    mocks.loading = false;
    rerender(<PopoverPanel />);
    await settle();

    const root = document.querySelector(".pop");
    expect(root).not.toBe(loadingRoot);
    expect(first.disconnected).toBe(true);
    expect(last(observers)!.node).toBe(root);
    expect(last(observers)!.disconnected).toBe(false);
  });

  it("resizes when only the content's own state changes, with no focus event", async () => {
    mocks.snapshot = loaded;
    mocks.loading = false;
    render(<PopoverPanel />);
    await settle();
    const before = last(heights())!;

    // The error line is state inside the content; the panel around it does not render again.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    });

    expect(screen.getByText(/Another process is using your accounts right now/)).toBeInTheDocument();
    expect(last(heights())).toBeGreaterThan(before);
  });

  it("does not call setSize again for a re-render that changed nothing", async () => {
    mocks.snapshot = loaded;
    mocks.loading = false;
    const { rerender } = render(<PopoverPanel />);
    await settle();
    const calls = sizes.length;

    rerender(<PopoverPanel />);
    await settle();

    expect(sizes.length).toBe(calls);
  });
});
