import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import AboutSection from "@/components/AboutSection";
import type { UseUpdateResult } from "@/lib/useUpdate";

const idle: UseUpdateResult = {
  status: null,
  checking: false,
  install: { kind: "idle" },
  blocked: null,
  available: false,
  check: async () => {},
  startInstall: async () => {},
};
const available: UseUpdateResult = {
  ...idle,
  status: { kind: "available", version: "0.5.0", highlights: ["One", "Two"] } as unknown as UseUpdateResult["status"],
  available: true,
};

async function mount(update: UseUpdateResult) {
  render(<AboutSection update={update} />);
  await act(async () => {});
}

describe("About: updates", () => {
  it("checks only when asked", async () => {
    const check = vi.fn(async () => {});
    await mount({ ...idle, check });
    expect(check).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));

    expect(check).toHaveBeenCalledTimes(1);
  });

  it("shows what is new and installs only on a click", async () => {
    const startInstall = vi.fn(async () => {});
    await mount({ ...available, startInstall });
    expect(screen.getByText("Two")).toBeInTheDocument();
    expect(startInstall).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Install 0.5.0" }));

    expect(startInstall).toHaveBeenCalledTimes(1);
  });

  it("offers no install while a switch would be cut off, and says why", async () => {
    await mount({ ...available, blocked: "A switch is going on. Update when it is done." });

    expect(screen.queryByRole("button", { name: /^Install/ })).not.toBeInTheDocument();
    expect(screen.getByText("A switch is going on. Update when it is done.")).toBeInTheDocument();
  });

  it("shows how far the install is, with nothing left to press", async () => {
    await mount({ ...available, install: { kind: "installing", progress: { downloaded: 25, total: 100 } } });

    expect(screen.getByRole("status")).toHaveTextContent("Installing, 25%");
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeDisabled();
  });

  it("says why an install failed and where to download it instead", async () => {
    await mount({ ...available, install: { kind: "failed", message: "no network" } });

    expect(screen.getByText(/Couldn't install: no network\. You can download it/)).toBeInTheDocument();
  });
});
