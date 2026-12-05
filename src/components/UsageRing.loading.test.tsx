import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import UsageRing from "@/components/UsageRing";

// F2: the global `.loading` rule in app.css draws the three-segment meter mark
// over anything that carries the class, so a loading ring must not carry it.

describe("UsageRing while loading (F2)", () => {
  it("does not carry the global .loading class", () => {
    const { container } = render(<UsageRing pct={null} loading label="Loading usage" />);
    const ring = container.querySelector(".usage-ring")!;

    expect(ring.classList.contains("loading")).toBe(false);
    expect(container.querySelector(".loading")).toBeNull();
    expect(ring).toHaveClass("usage-ring--loading");
  });

  it("still draws the dashed circle with two dots, and no arc", () => {
    const { container } = render(<UsageRing pct={null} loading label="Loading usage" />);

    expect(container.querySelector(".usage-ring-arc")).toBeNull();
    expect(container.querySelector(".usage-ring-track")?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(container.querySelector(".usage-ring-num")?.textContent).toBe("··");
  });

  it("leaves a ring that is not loading without the modifier", () => {
    const { container } = render(<UsageRing pct={40} label="naim, 40 %" />);

    expect(container.querySelector(".usage-ring--loading")).toBeNull();
  });
});
