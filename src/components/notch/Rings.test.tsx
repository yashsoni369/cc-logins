import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import Rings, { ringColour } from "@/components/notch/Rings";
import { accountFace, type DisplayMode } from "@/lib/notchFace";
import type { Account, Usage } from "@/types";

const account = (usage: Usage | undefined): Account => ({ number: 1, email: "a@example.com", active: true, usageStatus: "ok", usage });

function rings(usage: Usage | undefined, mode: DisplayMode = "used") {
  const { container } = render(<Rings face={accountFace(account(usage), false)} mode={mode} />);
  const all = Array.from(container.querySelectorAll("circle"));
  return {
    arcs: all.filter((c) => c.classList.contains("narc")).map((c) => c.getAttribute("stroke-dasharray")),
    dotted: all.filter((c) => c.getAttribute("stroke") === "var(--dots)").length,
    tracks: all.filter((c) => c.getAttribute("stroke") === "var(--track)").length,
    svg: container.querySelector("svg"),
  };
}

describe("the widget's rings", () => {
  it("draws the 5-hour, week and Fable limits from the outside in, each as full as it is used", () => {
    const { arcs, tracks } = rings({ fiveHour: { pct: 25 }, sevenDay: { pct: 50 }, scoped: [{ name: "Fable", pct: 75 }] });
    expect(arcs).toEqual(["25 100", "50 100", "75 100"]);
    expect(tracks).toBe(3);
  });

  it("fills with what is left when that is what the user chose", () => {
    expect(rings({ fiveHour: { pct: 25 } }, "left").arcs).toEqual(["75 100"]);
  });

  it("draws an unknown reading as a dotted ring, never as an empty one", () => {
    expect(rings(undefined)).toMatchObject({ arcs: [], dotted: 1, tracks: 0 });
    expect(rings({ fiveHour: { pct: 0 }, sevenDay: { pct: 40 }, unread: ["fiveHour"] })).toMatchObject({ arcs: ["40 100"], dotted: 1 });
  });

  it("draws a real zero as an empty ring", () => {
    expect(rings({ fiveHour: { pct: 0 } })).toMatchObject({ arcs: [], dotted: 0, tracks: 1 });
  });

  it("turns amber when little is left and red when it is used up, whichever ring it is", () => {
    expect(ringColour(0, 26)).toBe("var(--r1)");
    expect(ringColour(1, 26)).toBe("var(--r2)");
    expect(ringColour(1, 25)).toBe("var(--warn)");
    expect(ringColour(2, 1)).toBe("var(--warn)");
    expect(ringColour(2, 0)).toBe("var(--bad)");
  });

  it("is decoration: the button around it says it in words", () => {
    expect(rings({ fiveHour: { pct: 1 } }).svg).toHaveAttribute("aria-hidden", "true");
  });
});
