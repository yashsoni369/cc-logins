import { describe, expect, it } from "vitest";

import { RANGES, thin, type Pt } from "./dashboard";

// ── ranges ───────────────────────────────────────────────────────────────────

describe("ranges", () => {
  it("plots raw samples only where individual cycles are still readable", () => {
    // A day is always drawable and a month never is: prune deletes samples
    // once they age past retention, so a long range asked for in samples comes
    // back progressively emptier. A week genuinely depends on how busy it was,
    // so it decides from the data rather than in advance.
    expect(RANGES["24h"].source).toBe("samples");
    expect(RANGES["7d"].source).toBe("auto");
    expect(RANGES["30d"].source).toBe("daily");
    expect(RANGES.all.source).toBe("daily");
  });
});

// ── thin ─────────────────────────────────────────────────────────────────────

describe("thin", () => {
  const run = (values: number[]): Pt[] => values.map((v, i) => ({ x: i / (values.length - 1), v }));

  it("leaves a short run alone", () => {
    const r = run([1, 2, 3]);
    expect(thin(r, 10)).toBe(r);
  });

  it("keeps the peak, which every-nth sampling would drop", () => {
    // The spike is the reason this chart exists: it is what triggers a switch.
    const values = new Array(400).fill(10);
    values[137] = 99;
    const out = thin(run(values), 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(Math.max(...out.map((p) => p.v))).toBe(99);
  });

  it("keeps the trough too, so a reset still reads as a reset", () => {
    const values = new Array(400).fill(80);
    values[201] = 2;
    const out = thin(run(values), 40);
    expect(Math.min(...out.map((p) => p.v))).toBe(2);
  });

  it("emits points in time order", () => {
    const values = Array.from({ length: 300 }, (_, i) => (i % 7) * 14);
    const out = thin(run(values), 30);
    const xs = out.map((p) => p.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("degrades safely at absurd limits", () => {
    expect(thin([], 10)).toEqual([]);
    expect(thin(run([1, 2, 3]), 0)).toHaveLength(1);
    expect(thin(run([1, 2, 3]), 1)).toHaveLength(1);
  });
});
