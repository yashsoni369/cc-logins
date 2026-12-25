import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IpcError } from "@/lib/api";
import { mockSnapshot } from "@/lib/mock";
import type { UseSnapshotResult } from "@/lib/useSnapshot";
import type { Snapshot } from "@/types";

// U3: with no account there is no usage to refresh and nobody to hold or turn
// off auto-switch for, so the first-run, loading-failed and empty shells do not
// list those three actions in the palette. With accounts they do.

const mocks = vi.hoisted(() => ({ snap: null as unknown, phase: "monitoring" as string }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  hasBackend: () => true,
  onNavigate: async () => () => {},
}));
vi.mock("@/lib/useSnapshot", () => ({ useSnapshot: () => mocks.snap }));
vi.mock("@/lib/useDaemonStatus", () => ({
  useDaemonStatus: () => ({
    status: { revision: 1, policyRevision: 1, phase: { kind: mocks.phase }, updatedAt: "2026-12-04T12:00:00Z" },
    live: true,
    loading: false,
    error: null,
  }),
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

const AUTO_SWITCH_AND_REFRESH = ["Check the numbers again", "Stay on this account for 1 hour", "Turn off auto-switch"];

async function openPalette() {
  render(<App />);
  await screen.findByRole("navigation", { name: "Main" });
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return screen.findByRole("combobox");
}

describe("the palette's actions without accounts (U3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.phase = "monitoring";
  });

  const shells: Array<[string, () => void]> = [
    ["an unconfigured install", () => setSnap({ error: new IpcError("notConfigured") })],
    ["a failed first snapshot", () => setSnap({ error: new Error("usage service unreachable") })],
    ["a snapshot with no accounts", () => setSnap({ snapshot: noAccounts })],
  ];

  for (const [name, arrange] of shells) {
    it(`hides refresh, hold and turn-off in ${name}`, async () => {
      arrange();
      const input = await openPalette();

      for (const label of AUTO_SWITCH_AND_REFRESH) {
        fireEvent.change(input, { target: { value: label.split(" ").slice(0, 2).join(" ") } });
        expect(screen.queryByText(label), label).not.toBeInTheDocument();
      }
    });

    it(`still offers Quit and sign-in in ${name}`, async () => {
      arrange();
      const input = await openPalette();

      fireEvent.change(input, { target: { value: "Quit" } });
      expect(screen.getByText("Quit CC Logins")).toBeInTheDocument();
      fireEvent.change(input, { target: { value: "Add an" } });
      expect(screen.getByText("Add an account")).toBeInTheDocument();
    });
  }
});

describe("the palette's actions with accounts (U3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.phase = "monitoring";
    setSnap({ snapshot: mockSnapshot });
  });

  it("offers refresh, hold and turn-off", async () => {
    const input = await openPalette();

    for (const label of AUTO_SWITCH_AND_REFRESH) {
      fireEvent.change(input, { target: { value: label.split(" ").slice(0, 2).join(" ") } });
      expect(screen.getByText(label), label).toBeInTheDocument();
    }
  });
});
