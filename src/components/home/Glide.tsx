import { useRef, type PointerEvent } from "react";

export interface GlidePoint {
  t: number;
  /** Height on the chart, 0..100. */
  h: number;
}

export interface GlideData {
  from: number;
  to: number;
  now: number;
  /** Measured stretches. Unmeasured time is a gap between them. */
  runs: GlidePoint[][];
  /** Where it stands now. */
  current: number;
  /** Where the forecast ends, or null when there is no pace to go by. */
  ahead: GlidePoint | null;
  /** What happens, in words, under the chart. */
  outcome: string | null;
  refill: string | null;
  tip: (p: GlidePoint) => string;
}

/** What is left, falling from the last refill to now, then the forecast as a dashed line. */
export default function Glide({ data }: { data: GlideData }) {
  const line = useRef<HTMLSpanElement>(null);
  const { from, to, now, runs, current, ahead, outcome, refill } = data;
  const x = (t: number) => 4 + (Math.max(0, Math.min(1, (t - from) / (to - from))) * 90);
  const y = (h: number) => 86 - Math.max(0, Math.min(100, h)) * 0.8;
  const path = (run: GlidePoint[]) => run.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(2)} ${y(p.h).toFixed(2)}`).join("");
  const end = ahead ? x(ahead.t) : x(now);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = from + (((e.clientX - box.left) / box.width) * 100 - 4) / 90 * (to - from);
    let near: GlidePoint | null = null;
    for (const p of runs.flat()) if (!near || Math.abs(p.t - t) < Math.abs(near.t - t)) near = p;
    const hit = near && t <= now && Math.abs(near.t - t) < (to - from) * 0.06 ? near : null;
    if (hit) e.currentTarget.dataset.tip = data.tip(hit);
    else delete e.currentTarget.dataset.tip;
    if (line.current) {
      line.current.style.opacity = hit ? "0.8" : "0";
      if (hit) line.current.style.left = `${x(hit.t)}%`;
    }
  };
  const onLeave = () => {
    if (line.current) line.current.style.opacity = "0";
  };

  return (
    <div className="gl" onPointerMove={onMove} onPointerLeave={onLeave}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={[outcome, refill].filter(Boolean).join(". ") || "No forecast yet"}>
        {runs.map((run, i) => (
          <g key={i}>
            {run.length > 1 && (
              <path d={`${path(run)}L${x(run[run.length - 1]?.t ?? now)} 86L${x(run[0]?.t ?? from)} 86Z`} fill="#fff" fillOpacity=".24" />
            )}
            <path d={path(run)} fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        {ahead && (
          <path
            d={`M${x(now)} ${y(current)}L${x(ahead.t)} ${y(ahead.h)}`}
            fill="none"
            stroke="#fff"
            strokeWidth="2.4"
            strokeDasharray="3 5"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <path d="M0 86H100" stroke="#fff" strokeOpacity=".5" vectorEffect="non-scaling-stroke" />
        {refill && <path d={`M${x(to)} 40V86`} stroke="#fff" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
      </svg>
      <span className="dot" style={{ left: `${x(now)}%`, top: `${y(current)}%` }} />
      <span className="cx" ref={line} />
      <div className="lbs" aria-hidden="true">
        {outcome && (
          <>
            <i style={{ flexBasis: `calc(${end}% - 90px)` }} />
            <span>{outcome}</span>
          </>
        )}
        <span className="lbs-end">{refill}</span>
      </div>
    </div>
  );
}
