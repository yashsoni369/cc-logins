import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UseUpdateResult } from "@/lib/useUpdate";

// F4: when Quit fails, the message belongs next to the Quit button, not in the
// banner at the top of the About page, where it sat about 560 px away.

const mocks = vi.hoisted(() => ({ quitApp: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  quitApp: mocks.quitApp,
}));

import AboutSection from "@/components/AboutSection";

const noUpdate: UseUpdateResult = {
  status: null,
  checking: false,
  install: { kind: "idle" },
  blocked: null,
  available: false,
  check: async () => {},
  startInstall: async () => {},
};

async function mount() {
  render(<AboutSection update={noUpdate} binaryStatus={null} />);
  await act(async () => {});
}

const quitButton = () => screen.getByRole("button", { name: "Quit CC Logins" });

describe("About: Quit failing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows nothing before Quit is pressed", async () => {
    await mount();

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("puts the message in the Quit row, first sentence unchanged, with a next step", async () => {
    mocks.quitApp.mockRejectedValue(new Error("no"));
    await mount();

    fireEvent.click(quitButton());
    await act(async () => {});

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/^Couldn't quit CC Logins\. /);
    expect(alert.textContent).toMatch(/Try again/);
    // The same field as the button, so the two are on screen together.
    expect(alert.closest(".field")).toBe(quitButton().closest(".field"));
    // And no longer in the banner at the top of the page.
    expect(document.querySelector(".banner.danger")).toBeNull();
  });

  it("clears the message when Quit is pressed again", async () => {
    mocks.quitApp.mockRejectedValueOnce(new Error("no")).mockReturnValueOnce(new Promise(() => {}));
    await mount();

    fireEvent.click(quitButton());
    await act(async () => {});
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.click(quitButton());
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
