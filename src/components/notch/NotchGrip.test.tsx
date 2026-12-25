import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NotchStatus } from "@/types";

const calls: string[] = [];
const mocks = vi.hoisted(() => ({
  notchDragStart: vi.fn(),
  notchDragMove: vi.fn(),
  notchDragEnd: vi.fn(),
  notchNudge: vi.fn(),
  notchCommitOffset: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  ...mocks,
}));

import NotchGrip from "@/components/notch/NotchGrip";

const status = (offset: number | null): NotchStatus => ({
  supported: true,
  enabled: true,
  active: true,
  reason: null,
  shape: "curved",
  offset,
  mode: "collapsed",
});

/** Let queued promise work and the pending animation frame run. */
async function flush(ms = 20) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

describe("NotchGrip", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    calls.length = 0;
    mocks.notchDragStart.mockImplementation(async () => void calls.push("start"));
    mocks.notchDragMove.mockImplementation(async () => {
      calls.push("move");
      return 0.4;
    });
    mocks.notchDragEnd.mockImplementation(async () => {
      calls.push("end");
      return status(0.4);
    });
    mocks.notchNudge.mockImplementation(async (step: string) => {
      calls.push(`nudge:${step}`);
      return 0.5;
    });
    mocks.notchCommitOffset.mockImplementation(async () => {
      calls.push("commit");
      return status(0.5);
    });
  });

  afterEach(() => {
    // Unmount first: leaving with an unsaved nudge saves it, and that must not leak into the next test.
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("is a vertical slider named Widget position, valued by the offset in percent", () => {
    render(<NotchGrip offset={0.38} />);
    const slider = screen.getByRole("slider", { name: "Widget position" });

    expect(slider).toHaveAttribute("aria-orientation", "vertical");
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "100");
    expect(slider).toHaveAttribute("aria-valuenow", "38");
    expect(slider).toHaveAttribute("tabindex", "0");
  });

  it("reads 50 when the notch is centred", () => {
    render(<NotchGrip offset={null} />);

    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "50");
  });

  it("shows a flat bar on the side it cannot go at the top and bottom limits", () => {
    const { rerender } = render(<NotchGrip offset={0} />);
    expect(screen.getByRole("slider")).toHaveAttribute("data-grip-state", "top");

    rerender(<NotchGrip offset={1} />);
    expect(screen.getByRole("slider")).toHaveAttribute("data-grip-state", "bottom");

    rerender(<NotchGrip offset={0.5} />);
    expect(screen.getByRole("slider")).toHaveAttribute("data-grip-state", "idle");
  });

  it("drags in order: start, then moves, then end", async () => {
    const onDraggingChange = vi.fn();
    render(<NotchGrip offset={0.5} onDraggingChange={onDraggingChange} />);
    const slider = screen.getByRole("slider");

    fireEvent.pointerDown(slider, { button: 0, pointerId: 1 });
    expect(onDraggingChange).toHaveBeenLastCalledWith(true);
    expect(slider).toHaveAttribute("data-grip-state", "drag");

    fireEvent.pointerMove(slider, { pointerId: 1 });
    fireEvent.pointerMove(slider, { pointerId: 1 });
    await flush();
    // Two moves inside one frame make one call.
    expect(calls).toEqual(["start", "move"]);

    fireEvent.pointerUp(slider, { pointerId: 1 });
    await flush();
    expect(calls).toEqual(["start", "move", "end"]);
    expect(onDraggingChange).toHaveBeenLastCalledWith(false);
    expect(slider).toHaveAttribute("aria-valuenow", "40");
  });

  it("sends a move that is still waiting for its frame before it ends", async () => {
    render(<NotchGrip offset={0.5} />);
    const slider = screen.getByRole("slider");

    fireEvent.pointerDown(slider, { button: 0, pointerId: 1 });
    fireEvent.pointerMove(slider, { pointerId: 1 });
    fireEvent.pointerUp(slider, { pointerId: 1 });
    await flush();

    expect(calls).toEqual(["start", "move", "end"]);
  });

  it("ignores the right button and moves without a drag", async () => {
    render(<NotchGrip offset={0.5} />);
    const slider = screen.getByRole("slider");

    fireEvent.pointerDown(slider, { button: 2, pointerId: 1 });
    fireEvent.pointerMove(slider, { pointerId: 1 });
    await flush();

    expect(calls).toEqual([]);
  });

  it("turns the arrow, page and end keys into nudges", async () => {
    render(<NotchGrip offset={0.5} />);
    const slider = screen.getByRole("slider");

    const keys: Array<[string, string]> = [
      ["ArrowUp", "up"],
      ["ArrowDown", "down"],
      ["PageUp", "pageUp"],
      ["PageDown", "pageDown"],
      ["Home", "home"],
      ["End", "end"],
    ];
    for (const [key, step] of keys) {
      fireEvent.keyDown(slider, { key });
      await flush(1);
      expect(mocks.notchNudge).toHaveBeenLastCalledWith(step);
    }
    expect(mocks.notchNudge).toHaveBeenCalledTimes(6);
  });

  it("saves once, 600 ms after the last key", async () => {
    render(<NotchGrip offset={0.5} />);
    const slider = screen.getByRole("slider");

    fireEvent.keyDown(slider, { key: "ArrowDown" });
    await flush(300);
    fireEvent.keyDown(slider, { key: "ArrowDown" });
    await flush(300);
    fireEvent.keyDown(slider, { key: "ArrowDown" });
    await flush(599);
    expect(mocks.notchCommitOffset).not.toHaveBeenCalled();

    await flush(1);
    expect(mocks.notchCommitOffset).toHaveBeenCalledTimes(1);
    await flush(2000);
    expect(mocks.notchCommitOffset).toHaveBeenCalledTimes(1);
    expect(calls[calls.length - 1]).toBe("commit");
  });

  it("leaves other keys alone", async () => {
    render(<NotchGrip offset={0.5} />);

    fireEvent.keyDown(screen.getByRole("slider"), { key: "a" });
    await flush(700);

    expect(mocks.notchNudge).not.toHaveBeenCalled();
    expect(mocks.notchCommitOffset).not.toHaveBeenCalled();
  });

  it("does not lose an unsaved nudge when it unmounts", async () => {
    const { unmount } = render(<NotchGrip offset={0.5} />);

    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowUp" });
    await flush(10);
    unmount();
    await flush(10);

    expect(mocks.notchCommitOffset).toHaveBeenCalledTimes(1);
  });
});
