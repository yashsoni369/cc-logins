import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IpcError, type NavigatePayload } from "@/lib/api";
import { mockSnapshot } from "@/lib/mock";
import type { UseSnapshotResult } from "@/lib/useSnapshot";
import type { Snapshot } from "@/types";

// B4: a machine with no accounts, a snapshot still loading, or a first
// snapshot that failed has no dashboard — but the notch's menu sends people to
// Settings (where "Show the notch" and Quit are), so those states must keep a
// way into Settings, the palette and Quit.

const mocks = vi.hoisted(() => ({
  navigate: null as null | ((payload: NavigatePayload) => void),
  quitApp: vi.fn(),
  snap: null as unknown,
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  onNavigate: async (handler: (payload: NavigatePayload) => void) => {
    mocks.navigate = handler;
    return () => {};
  },
  quitApp: mocks.quitApp,
}));

vi.mock("@/lib/useSnapshot", () => ({
  useSnapshot: () => mocks.snap,
}));

// Loaded up front: the first load of a lazy screen can outlast the wait on a busy machine.
import "./components/CommandPalette";
import App from "./App";

function setSnap(partial: Partial<UseSnapshotResult>) {
  mocks.snap = {
    snapshot: null,
    live: true,
    loading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    ...partial,
  } satisfies UseSnapshotResult;
}

const noAccounts: Snapshot = {
  ...mockSnapshot,
  activeAccountNumber: undefined,
  environments: mockSnapshot.environments.map((e) => ({ ...e, accounts: [] })),
};

const states: Array<[string, () => void, RegExp]> = [
  [
    "an unconfigured install",
    () => setSnap({ error: new IpcError("notConfigured") }),
    /Never get stopped halfway/,
  ],
  [
    "a failed first snapshot",
    () => setSnap({ error: new Error("usage service unreachable") }),
    /Can.t load your accounts/,
  ],
  ["a snapshot that is still loading", () => setSnap({ loading: true }), /^$/],
  [
    "a snapshot with no accounts",
    () => setSnap({ snapshot: noAccounts }),
    /Never get stopped halfway/,
  ],
];

describe.each(states)("App with %s", (_name, arrange, homeHeading) => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.navigate = null;
    mocks.quitApp.mockResolvedValue(undefined);
    arrange();
  });

  it("keeps Home's own view and offers Settings and Search in the nav", async () => {
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("button", { name: "Home" })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: "Settings" })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /Search/ })).toBeInTheDocument();
    // Usage has nothing to show without accounts.
    expect(within(nav).queryByRole("button", { name: "Usage" })).not.toBeInTheDocument();
    if (homeHeading.source !== "^$") {
      expect(await screen.findByRole("heading", { name: homeHeading })).toBeInTheDocument();
    }
  });

  it("reaches Settings from the nav, with the notch switch, About's Quit, and back to Home", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));

    expect(await screen.findByRole("heading", { name: "On your screen" })).toBeInTheDocument();
    expect(await screen.findByRole("switch", { name: "Widget on the screen edge" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(screen.queryByRole("heading", { name: "On your screen" })).not.toBeInTheDocument();
  });

  it("shows Settings when the notch menu navigates there (app://navigate)", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "Main" });
    await act(async () => {});

    act(() => mocks.navigate?.({ view: "settings" }));

    expect(await screen.findByRole("heading", { name: "On your screen" })).toBeInTheDocument();
  });

  it("opens the palette with Ctrl+K and quits from it", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "Main" });

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "quit" } });
    expect(screen.getByText("Quit CC Logins")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });

    expect(mocks.quitApp).toHaveBeenCalledTimes(1);
  });

  it("pastes a key or token from the palette too, now that its form opens anywhere", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "Main" });

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "token" } });

    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByLabelText(/key or token/i)).toBeInTheDocument();
  });

  it("opens the palette from the Search button, without a Usage entry", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Search/ }));
    await screen.findByRole("combobox");

    expect(screen.getByRole("option", { name: "Go to Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Go to Usage" })).not.toBeInTheDocument();
  });
});

describe("App with accounts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSnap({ snapshot: mockSnapshot });
  });

  it("offers 'Paste a key or token' and shows its form when it is chosen", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "Main" });

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "token" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByLabelText(/key or token/i)).toBeInTheDocument();
  });

  it("has Usage in the nav", async () => {
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("button", { name: "Usage" })).toBeInTheDocument();
  });
});
