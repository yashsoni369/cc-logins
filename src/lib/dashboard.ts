/** The time ranges on Usage, and thinning a line without losing its peaks. */

// ── ranges ───────────────────────────────────────────────────────────────────

export type RangeKey = "24h" | "7d" | "30d" | "all";

export interface RangeSpec {
  key: RangeKey;
  /** Control label. */
  label: string;
  /** Prose for band subtitles, e.g. "last 7 days". */
  phrase: string;
  /**
   * Which read path backs the rotation chart.
   *
   * `"samples"` is raw readings, `"daily"` is rollups, and `"auto"` reads the
   * samples and falls back to rollups when they turn out to be too busy to
   * draw.
   *
   * A long range can never use samples: `HistoryStore::prune` compacts
   * anything past the retention window into daily rollups and deletes it, so
   * the far end of the window would come back progressively emptier.
   */
  source: "samples" | "daily" | "auto";
  /** Trailing hours to request when `source` is "samples". */
  hours: number;
  /** Trailing days, used for the load-balance grid in every range. */
  days: number;
}

export const RANGES: Record<RangeKey, RangeSpec> = {
  "24h": { key: "24h", label: "24h", phrase: "last 24 hours", source: "samples", hours: 24, days: 1 },
  /*
   * The range that can go either way, so it decides from the data.
   *
   * The 5-hour window resets about five times a day, so a busy week of raw
   * samples is thirty-odd sawtooth cycles overlaid across four accounts — a
   * scribble at any width. A quiet week, or a machine that has only been
   * recording for a few days, is a handful of legible lines and aggregating it
   * to seven points throws away everything worth seeing. Neither answer is
   * right in advance.
   */
  "7d": { key: "7d", label: "7 days", phrase: "last 7 days", source: "auto", hours: 168, days: 7 },
  "30d": { key: "30d", label: "30 days", phrase: "last 30 days", source: "daily", hours: 720, days: 30 },
  // Retention defaults to 90 days; asking for a year simply returns whatever
  // exists rather than pretending to a fixed span.
  all: { key: "all", label: "All", phrase: "all recorded history", source: "daily", hours: 8760, days: 365 },
};

// ── series ───────────────────────────────────────────────────────────────────

/** A point positioned by time, `x` normalised to 0..1 across the series span. */
export interface Pt {
  x: number;
  v: number;
}

/**
 * Thin a run to at most `max` points without flattening its spikes.
 *
 * Plain every-nth sampling drops peaks, and a quota chart exists to show
 * peaks — the spike that triggers a switch is the whole point. Each bucket
 * therefore contributes its highest and lowest reading, in the order they
 * occurred, which preserves the envelope at any zoom.
 */
export function thin(run: Pt[], max: number): Pt[] {
  if (max < 2) return run.length ? [run[0] as Pt] : [];
  if (run.length <= max) return run;

  const buckets = Math.max(1, Math.floor(max / 2));
  const size = run.length / buckets;
  const out: Pt[] = [];

  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * size);
    const end = Math.min(run.length, Math.max(start + 1, Math.floor((b + 1) * size)));
    let lo = run[start] as Pt;
    let hi = lo;
    for (let i = start; i < end; i++) {
      const p = run[i] as Pt;
      if (p.v < lo.v) lo = p;
      if (p.v > hi.v) hi = p;
    }
    const [first, second] = lo.x <= hi.x ? [lo, hi] : [hi, lo];
    out.push(first);
    if (second !== first) out.push(second);
  }
  return out;
}

// ── pooled headroom ──────────────────────────────────────────────────────────

// ── load balance ─────────────────────────────────────────────────────────────

// ── insights ─────────────────────────────────────────────────────────────────
