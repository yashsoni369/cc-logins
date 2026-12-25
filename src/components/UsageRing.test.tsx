import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UsageRing from "@/components/UsageRing";
import { DisplayModeProvider } from "@/lib/displayMode";

function ring(container: HTMLElement) {
  return {
    arc: container.querySelector(".usage-ring-arc"),
    track: container.querySelector(".usage-ring-track"),
    pips: container.querySelectorAll(".usage-ring-pip"),
    text: container.querySelector(".usage-ring-num")?.textContent,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("UsageRing", () => {
  it("draws the arc from 12 o'clock, in proportion to utilisation", () => {
    const { container } = render(<UsageRing pct={25} label="naim, 25 %, 5-hour window, ok" />);
    const { arc, text } = ring(container);

    expect(arc).not.toBeNull();
    expect(arc?.getAttribute("transform")).toMatch(/^rotate\(-90 /);
    const circumference = Number(arc?.getAttribute("stroke-dasharray"));
    expect(Number(arc?.getAttribute("stroke-dashoffset"))).toBeCloseTo(circumference * 0.75, 6);
    expect(text).toBe("25");
  });

  it("never draws unknown usage as zero: dots, no arc", () => {
    const { container } = render(<UsageRing pct={null} label="naim, usage unknown" />);
    const { arc, text } = ring(container);

    expect(arc).toBeNull();
    expect(text).toBe("··");
    expect(text).not.toBe("0");
  });

  it("colours by quota state only, and marks it with one pip for amber and two for red", () => {
    const state = (pct: number) => {
      const { container, unmount } = render(<UsageRing pct={pct} label={`${pct} %`} />);
      const out = {
        state: container.querySelector(".usage-ring")?.getAttribute("data-state"),
        pips: ring(container).pips.length,
      };
      unmount();
      return out;
    };

    expect(state(74)).toEqual({ state: "ok", pips: 0 });
    expect(state(75)).toEqual({ state: "caution", pips: 1 });
    expect(state(89)).toEqual({ state: "caution", pips: 1 });
    expect(state(90)).toEqual({ state: "danger", pips: 2 });
    expect(state(100)).toEqual({ state: "danger", pips: 2 });
  });

  it("shows a stale reading as a dashed track with no arc, keeping the number", () => {
    const { container } = render(<UsageRing pct={61} stale label="naim, 61 %, stale" />);
    const { arc, track, pips, text } = ring(container);

    expect(arc).toBeNull();
    expect(track?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(pips).toHaveLength(0);
    expect(text).toBe("61");
    expect(container.querySelector(".usage-ring")).toHaveClass("stale");
  });

  it("shows loading as a dashed track with no arc and no number", () => {
    const { container } = render(<UsageRing pct={null} loading label="Loading" />);
    const { arc, track, text } = ring(container);

    expect(arc).toBeNull();
    expect(track?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(text).toBe("··");
    expect(container.querySelector(".usage-ring")).toHaveClass("usage-ring--loading");
  });

  it("clamps out-of-range readings", () => {
    const { container } = render(<UsageRing pct={140} label="over" />);
    const { arc, text } = ring(container);

    expect(Number(arc?.getAttribute("stroke-dashoffset"))).toBeCloseTo(0, 6);
    expect(text).toBe("100");
  });

  it("has one accessible name and hides the drawing from assistive tech", () => {
    const { container } = render(<UsageRing pct={61} label="naim, 61 %, 5-hour window, ok" />);

    expect(screen.getByRole("img", { name: "naim, 61 %, 5-hour window, ok" })).toBeInTheDocument();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("reads what remains in left mode while the arc and colour follow utilisation", () => {
    const { container } = render(
      <DisplayModeProvider value="left">
        <UsageRing pct={92} label="naim, 92 %" />
      </DisplayModeProvider>,
    );
    const { arc, text } = ring(container);

    expect(text).toBe("8");
    expect(container.querySelector(".usage-ring")).toHaveAttribute("data-state", "danger");
    const circumference = Number(arc?.getAttribute("stroke-dasharray"));
    expect(Number(arc?.getAttribute("stroke-dashoffset"))).toBeCloseTo(circumference * 0.08, 6);
  });

  it("animates only when the user has not asked for reduced motion", () => {
    const transitionFor = (noPreference: boolean) => {
      vi.stubGlobal(
        "matchMedia",
        (query: string) =>
          ({ matches: noPreference && query.includes("no-preference") }) as MediaQueryList,
      );
      const { container, unmount } = render(<UsageRing pct={40} label="40 %" />);
      const value = (container.querySelector(".usage-ring-arc") as SVGElement).style.transition;
      unmount();
      return value;
    };

    expect(transitionFor(true)).toContain("stroke-dashoffset");
    expect(transitionFor(false)).toBe("");
  });

  it("does not animate where matchMedia does not exist", () => {
    const { container } = render(<UsageRing pct={40} label="40 %" />);
    expect((container.querySelector(".usage-ring-arc") as SVGElement).style.transition).toBe("");
  });
});
