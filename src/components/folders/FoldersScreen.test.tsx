import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import FoldersScreen from "@/components/folders/FoldersScreen";
import { ToastProvider } from "@/components/ui/ToastRegion";
import { useFolders } from "@/lib/useFolders";
import type { Account, Folder, FolderScan, StuckChats } from "@/types";

/*
 * The bug this file exists for: someone linked a folder, closed its chat and
 * opened it again in the same terminal. That terminal was older than the first
 * link, so the chat stayed on the old account and nothing had said it would.
 */
vi.mock("@/lib/useFolders", () => ({ useFolders: vi.fn() }));

const accounts: Account[] = [1, 2].map((number) => ({
  number,
  alias: `Account ${number}`,
  email: `a${number}@example.com`,
  active: number === 1,
  usageStatus: "ok",
  usage: { fiveHour: { pct: 20 } },
}));

const folder = (linkedAccount: number | null, stuck: StuckChats[] = [], openChats = 0): Folder => ({
  path: "/Users/you/studio",
  name: "studio",
  place: "~/studio",
  lastUsed: null,
  recentChats: 0,
  openChats,
  stuck,
  linkedAccount,
  follows: null,
  hasKey: false,
  gone: false,
  copies: 0,
});

const scan = (one: Folder, needsNewTerminal: boolean): FolderScan => ({ folders: [one], missing: 0, canLink: true, needsNewTerminal, agents: 0 });

/** Picks an account for the folder and returns what is said afterwards. */
async function change(before: FolderScan, after: FolderScan, account: string): Promise<string> {
  vi.mocked(useFolders).mockReturnValue({ scan: before, at: Date.now(), scanning: false, failed: false, rescan: () => Promise.resolve(after) });
  render(
    <ToastProvider>
      <FoldersScreen accounts={accounts} locked={false} onLink={() => Promise.resolve()} hasWsl={false} />
    </ToastProvider>,
  );
  fireEvent.change(screen.getByLabelText("Account for studio"), { target: { value: account } });
  return (await screen.findByText(/^studio now uses/)).textContent ?? "";
}

describe("FoldersScreen, after a link", () => {
  beforeEach(() => vi.mocked(useFolders).mockReset());

  it("sends an open chat that stays behind to a new terminal", async () => {
    const said = await change(scan(folder(null, [], 1), true), scan(folder(2, [{ why: "older", count: 1 }], 1), false), "2");
    expect(said).toContain("1 open chat won't change.");
    expect(said).toContain("Close it and run claude --continue in a new terminal.");
  });

  it("counts only the chats a new terminal helps", async () => {
    const stuck: StuckChats[] = [{ why: "vsCode", count: 1 }, { why: "older", count: 2 }];
    const said = await change(scan(folder(null, [], 3), false), scan(folder(2, stuck, 3), false), "2");
    expect(said).toContain("Close 2 of them and run claude --continue in a new terminal.");
  });

  it("says after the first link that open terminals don't know it, with no chat open", async () => {
    const said = await change(scan(folder(null), true), scan(folder(2), false), "2");
    expect(said).toContain("Open a new terminal to use it. The ones open now stay on Account 1.");
  });

  it("asks for nothing once terminals know links", async () => {
    const said = await change(scan(folder(null, [], 1), false), scan(folder(2, [], 1), false), "2");
    expect(said).toContain("1 open chat changes with the next message.");
    expect(said).not.toContain("new terminal");
  });

  it("asks for nothing after an unlink", async () => {
    const said = await change(scan(folder(2), false), scan(folder(null), false), "");
    expect(said).not.toContain("new terminal");
  });
});
