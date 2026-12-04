import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notchDragStart: vi.fn(),
  notchDragMove: vi.fn(),
  notchDragEnd: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  ...mocks,
}));

import NotchGrip from "@/components/notch/NotchGrip";

const status = {
  supported: true,
  enabled: true,
  active: true,
  reason: null,
  shape: "curved",
  offset: 0.4,
  mode: "collapsed",
} as const;

describe("NotchGrip: the end of a drag", () => {
  beforeEach(() => {
    mocks.notchDragStart.mockResolvedValue(undefined);
    mocks.notchDragMove.mockResolvedValue(0.4);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("reports the drag as settled only after the backend has answered the end", async () => {
    let finish: (value: typeof status) => void = () => {};
    mocks.notchDragEnd.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const settled = vi.fn();
    const dragging = vi.fn();
    render(<NotchGrip offset={null} onDragSettled={settled} onDraggingChange={dragging} />);
    const grip = screen.getByRole("slider");

    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(grip, { pointerId: 1 });
    await act(async () => {});

    // The pointer is up, but the backend has not ended the drag yet.
    expect(dragging).toHaveBeenLastCalledWith(false);
    expect(mocks.notchDragEnd).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    await act(async () => finish(status));

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("reports it settled when ending the drag failed, so the panel is never left held", async () => {
    mocks.notchDragEnd.mockRejectedValue(new Error("no window"));
    const settled = vi.fn();
    render(<NotchGrip offset={null} onDragSettled={settled} />);
    const grip = screen.getByRole("slider");

    fireEvent.pointerDown(grip, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(grip, { pointerId: 1 });
    await act(async () => {});

    expect(settled).toHaveBeenCalledTimes(1);
  });
});
