import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({ hasBackend: () => true }));

import { useSizeToContent } from "@/lib/useSizeToContent";

/** A node that measures `height` px. */
function nodeOf(height: number) {
  const node = document.createElement("div");
  document.body.append(node);
  vi.spyOn(node, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 44,
    bottom: height,
    width: 44,
    height,
    toJSON: () => ({}),
  });
  return node;
}

function reported(height: number, options: { minHeight?: number } = {}) {
  const onSize = vi.fn();
  renderHook(() => useSizeToContent({ current: nodeOf(height) }, { width: 44, onSize, ...options }));
  return onSize;
}

describe("useSizeToContent's floor (R4)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("keeps the popover's 120 px floor when no other is given", () => {
    expect(reported(52)).toHaveBeenCalledWith({ width: 44, height: 120 });
    expect(reported(10)).toHaveBeenCalledWith({ width: 44, height: 120 });
  });

  it("reports a taller content as it is, whatever the floor", () => {
    expect(reported(300)).toHaveBeenCalledWith({ width: 44, height: 300 });
    expect(reported(300, { minHeight: 40 })).toHaveBeenCalledWith({ width: 44, height: 300 });
  });

  it("takes a lower floor, so a short window is as short as its content", () => {
    expect(reported(52, { minHeight: 40 })).toHaveBeenCalledWith({ width: 44, height: 52 });
  });

  it("still holds the lower floor against a bad measurement", () => {
    expect(reported(0, { minHeight: 40 })).toHaveBeenCalledWith({ width: 44, height: 40 });
    expect(reported(12, { minHeight: 40 })).toHaveBeenCalledWith({ width: 44, height: 40 });
  });

  it("ignores a node that has left the page, which would measure as nothing", () => {
    const onSize = vi.fn();
    const gone = nodeOf(0);
    gone.remove();
    renderHook(() => useSizeToContent({ current: gone }, { width: 44, onSize }));
    expect(onSize).not.toHaveBeenCalled();
  });

  it("rounds a fractional height up", () => {
    expect(reported(52.2, { minHeight: 40 })).toHaveBeenCalledWith({ width: 44, height: 53 });
  });
});
