import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import CommandPalette, { type PaletteCommand } from "@/components/CommandPalette";

function commands(run: () => void): PaletteCommand[] {
  return [
    { id: "switch-2", group: "Switch to", label: "Personal", meta: "23%", keywords: ["p@example.com"], run },
    { id: "go-history", group: "Go to", label: "History", run: vi.fn() },
  ];
}

describe("CommandPalette", () => {
  it("filters as you type and runs the highlighted command on Enter", () => {
    const run = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette open commands={commands(run)} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "pers" } });
    expect(screen.queryByText("History")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onClose).toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs nothing just by opening", () => {
    const run = vi.fn();
    render(<CommandPalette open commands={commands(run)} onClose={vi.fn()} />);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("what a search matches", () => {
  const list = (run: () => void): PaletteCommand[] => [
    { id: "switch-2", group: "Switch to", icon: "refresh", label: "Switch to personal", keywords: ["person.two@example.com", "Acme Studio"], run },
    { id: "switch-4", group: "Switch to", icon: "refresh", label: "Switch to spare", keywords: ["setup-token-4@token.local", ""], run },
    { id: "add-token", group: "Actions", icon: "key", label: "Paste a key or token", run: vi.fn() },
  ];

  it.each(["paste", "token", "key"])("never lets %s and Enter switch accounts", (typed) => {
    const run = vi.fn();
    const all = list(run);
    render(<CommandPalette open commands={all} onClose={vi.fn()} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(run).not.toHaveBeenCalled();
    expect(all[2]!.run).toHaveBeenCalledTimes(1);
  });

  it.each(["pers", "switch personal", "person.two", "studio"])("finds an account by %s", (typed) => {
    render(<CommandPalette open commands={list(vi.fn())} onClose={vi.fn()} />);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: typed } });

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Switch to personal"]);
  });
});
