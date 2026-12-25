import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NavigatePayload } from "@/lib/api";

const mocks = vi.hoisted(() => ({
  navigate: null as null | ((payload: NavigatePayload) => void),
  unlisten: vi.fn(),
  quitApp: vi.fn(),
}));

// Everything else runs on the app's sample data (no backend), so only the two
// calls under test are replaced.
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  onNavigate: async (handler: (payload: NavigatePayload) => void) => {
    mocks.navigate = handler;
    return mocks.unlisten;
  },
  quitApp: mocks.quitApp,
}));

import App from "./App";

async function mount() {
  const view = render(<App />);
  await screen.findByRole("button", { name: "Settings" });
  return view;
}

describe("App and the widget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.navigate = null;
    mocks.quitApp.mockResolvedValue(undefined);
  });

  it("shows Settings when another window navigates there (app://navigate)", async () => {
    await mount();
    expect(screen.queryByRole("heading", { name: "On your screen" })).not.toBeInTheDocument();

    act(() => mocks.navigate?.({ view: "settings" }));

    expect(await screen.findByRole("heading", { name: "On your screen" })).toBeInTheDocument();
  });

  it("shows Home again on a navigate to home", async () => {
    await mount();
    act(() => mocks.navigate?.({ view: "settings" }));
    await screen.findByRole("heading", { name: "On your screen" });

    act(() => mocks.navigate?.({ view: "home" }));

    expect(screen.queryByRole("heading", { name: "On your screen" })).not.toBeInTheDocument();
  });

  it("stops listening when it unmounts", async () => {
    const { unmount } = await mount();
    await act(async () => {});

    unmount();

    expect(mocks.unlisten).toHaveBeenCalled();
  });

  it("lists Quit CC Logins in the command palette and runs quitApp", async () => {
    await mount();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "quit" } });
    expect(screen.getByText("Quit CC Logins")).toBeInTheDocument();
    expect(mocks.quitApp).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });

    expect(mocks.quitApp).toHaveBeenCalledTimes(1);
  });
});
