import { useDisplayMode } from "@/lib/displayMode";
import { quotaState } from "@/types";

export interface UsageRingProps {
  /**
   * Utilisation 0..100, or `null` when it is genuinely unknown. Unknown draws
   * "··" and no arc, never 0: "we could not read it" must not look like
   * "nothing used", the same rule `UsageMeter` follows.
   */
  pct: number | null;
  /** The reading is too old to trust: dashed track, no arc, the number stays. */
  stale?: boolean;
  /** No reading yet: dashed track, no arc, no number. */
  loading?: boolean;
  /** Shown instead of "··" when there is no percentage by nature, e.g. "$14" with no limit set. */
  text?: string;
  /** Width and height in px. */
  size?: number;
  /** The one accessible name, e.g. "naim, 61 %, 5-hour window, ok". */
  label: string;
}

const VIEW = 36;
const STROKE = 3.5;
const RADIUS = (VIEW - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * Severity marks under the number, so state never rests on hue alone. Mirrors
 * `severity_pips` in `src-tauri/src/tray.rs`: one for caution, two for danger.
 */
function pipCount(state: ReturnType<typeof quotaState>): 0 | 1 | 2 {
  if (state === "danger") return 2;
  if (state === "caution") return 1;
  return 0;
}

/** True when the user has not asked for reduced motion. No `matchMedia` means no motion. */
function motionAllowed(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: no-preference)").matches
  );
}

/**
 * One account's usage as a ring: the arc starts at 12 o'clock and fills
 * clockwise with the binding window's utilisation. Colour carries quota state
 * only (through `quotaState`, the same thresholds as the tray and the
 * meters); in "left" display mode the number reads what remains while the arc
 * and colour still follow utilisation.
 */
export default function UsageRing({ pct, stale = false, loading = false, text: noPctText, size = 32, label }: UsageRingProps) {
  const mode = useDisplayMode();
  const known = pct != null && Number.isFinite(pct);
  const clamped = known ? Math.max(0, Math.min(100, pct)) : null;

  const showArc = clamped !== null && !stale && !loading;
  const dashedTrack = stale || loading || (clamped === null && noPctText !== undefined);
  const state = clamped === null || loading || stale ? "ok" : quotaState(clamped);
  const pips = showArc ? pipCount(state) : 0;
  const text =
    loading || clamped === null ? ((!loading && noPctText) || "··") : String(Math.round(mode === "left" ? 100 - clamped : clamped));

  const centre = VIEW / 2;
  const arcColour = state === "ok" ? "var(--ink)" : `var(--${state}-fill, var(--${state}))`;
  const numberColour = state === "ok" ? "var(--ink)" : `var(--${state})`;
  const transition = motionAllowed() ? "stroke-dashoffset var(--dur-slow, 280ms) ease-out" : undefined;

  return (
    <span
      className={`usage-ring${stale ? " stale" : ""}${loading ? " usage-ring--loading" : ""}`}
      data-state={stale ? "stale" : state}
      data-reading={clamped === null || loading ? "none" : "read"}
      data-pips={pips}
      role="img"
      aria-label={label}
      style={{ display: "inline-block", width: size, height: size, lineHeight: 0 }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${VIEW} ${VIEW}`} aria-hidden="true" focusable="false">
        <circle
          className="usage-ring-track"
          cx={centre}
          cy={centre}
          r={RADIUS}
          fill="none"
          stroke="var(--line, currentColor)"
          strokeOpacity={dashedTrack ? 0.9 : 0.6}
          strokeWidth={STROKE}
          strokeDasharray={dashedTrack ? "2.5 3" : undefined}
        />
        {showArc && (
          <circle
            className="usage-ring-arc"
            cx={centre}
            cy={centre}
            r={RADIUS}
            fill="none"
            stroke={arcColour}
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - (clamped ?? 0) / 100)}
            transform={`rotate(-90 ${centre} ${centre})`}
            style={{ transition }}
          />
        )}
        <text
          className="usage-ring-num"
          x={centre}
          y={pips > 0 ? centre + 1 : centre + 4}
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill={stale || clamped === null ? "var(--muted)" : numberColour}
        >
          {text}
        </text>
        {Array.from({ length: pips }, (_, index) => (
          <circle
            key={index}
            className="usage-ring-pip"
            cx={centre + (index - (pips - 1) / 2) * 5}
            cy={centre + 8}
            r={1.4}
            fill={numberColour}
          />
        ))}
      </svg>
    </span>
  );
}
