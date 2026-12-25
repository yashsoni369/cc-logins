import { describe, expect, it } from "vitest";

import { notchMaxHeight } from "@/lib/notchLayout";

describe("notchMaxHeight", () => {
  it("is the work area less 8 px above and below, like the backend's cap", () => {
    expect(notchMaxHeight(1040)).toBe(1024);
    // 800x600 at 150% is a 533 px work area minus the taskbar: the case that clipped the grip.
    expect(notchMaxHeight(480)).toBe(464);
  });

  it("is unknown when the screen reports nothing usable", () => {
    expect(notchMaxHeight(undefined)).toBeNull();
    expect(notchMaxHeight(0)).toBeNull();
    expect(notchMaxHeight(-5)).toBeNull();
    expect(notchMaxHeight(Number.NaN)).toBeNull();
    expect(notchMaxHeight(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("never goes below one pixel", () => {
    expect(notchMaxHeight(10)).toBe(1);
  });
});
