import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import AboutSection from "@/components/AboutSection";
import type { UseUpdateResult } from "@/lib/useUpdate";

// U2: About's Quit button was as wide as the whole value column; the v3.2
// mockup (design/ux/about-quit-v3.2.html) draws it as wide as its label
// (`width: fit-content`). The other About buttons, "Check for updates" and
// "Download and install", were stretched the same way and now match.

interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule(
  "node:fs",
);
const read = (relative: string) => nodeFs.readFileSync(new URL(relative, import.meta.url), "utf8");
const appCss = read("../styles/app.css");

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
  status: { kind: "available", version: "0.5.0", highlights: [] } as unknown as UseUpdateResult["status"],
  available: true,
};

async function mount(update: UseUpdateResult) {
  render(<AboutSection update={update} binaryStatus={null} />);
  await act(async () => {});
}

describe("About's buttons are as wide as their label (U2)", () => {
  it("has a rule that sizes them to their label, only inside a field's value column", () => {
    const rule = /\n\.field \.v > \.about-btn \{([^}]*)\}/.exec(appCss)?.[1] ?? "";

    expect(rule).toMatch(/width:\s*fit-content/);
  });

  it("gives the Quit button that rule", async () => {
    await mount(idle);

    expect(screen.getByRole("button", { name: "Quit CC Logins" })).toHaveClass("btn", "about-btn");
  });

  it("gives 'Check for updates' the same", async () => {
    await mount(idle);

    expect(screen.getByRole("button", { name: "Check for updates" })).toHaveClass("btn", "about-btn");
  });

  it("gives 'Download and install' the same", async () => {
    await mount(available);

    expect(screen.getByRole("button", { name: /^Download and install/ })).toHaveClass("btn", "about-btn");
  });

  it("leaves the button's own look alone: no width on .btn itself", () => {
    const btn = /\n\.btn \{([^}]*)\}/.exec(appCss)?.[1] ?? "";

    expect(btn).not.toMatch(/width/);
  });
});
