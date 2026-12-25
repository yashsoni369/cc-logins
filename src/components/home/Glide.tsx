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
  /** Straight joins across time nobody measured, drawn faintly. */
  guess: GlidePoint[][];
  /** Where it stands now. */
  current: number;
  /** Where the forecast ends, or null when there is no pace to go by. */
  ahead: GlidePoint | null;
  /** What happens, in words, under the chart. */
  outcome: string | null;
  /** The two ends of the time axis, and how long until the right one. */
  start: string;
  refill: string | null;
  wait: string | null;
  /** "12%", beside the dot. */
  amount: string;
  /** What the top edge means, or null when nothing stops it. */
  top: "Limit" | "Full" | null;
  tip: (p: GlidePoint) => string;
}

/** Time runs left to right, from the last refill to the next. Dashed is the forecast; `old` means the dot is an old reading. */
export default function Glide({ data, old }: { data: GlideData; old: boolean }) {
  const line = useRef<HTMLSpanElement>(null);
  const { from, to, now, runs, guess, current, ahead, outcome, start, refill, wait, amount, top } = data;
  const limit = top === "Limit";
  // Spending and use climb, what is left falls: the label goes where the line is not.
  const climbs = top !== "Full";
  const x = (t: number) => 4 + (Math.max(0, Math.min(1, (t - from) / (to - from))) * 90);
  const y = (h: number) => 86 - Math.max(0, Math.min(100, h)) * 0.8;
  const path = (run: GlidePoint[]) => run.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(2)} ${y(p.h).toFixed(2)}`).join("");
  const end = ahead ? x(ahead.t) : x(now);

  // The top line's word steps aside when the dot is on it.
  const onCap = current > 86 && (limit ? x(now) > 50 && x(now) < 68 : x(now) < 14);
  const capAt = limit ? (onCap ? 86 : 56) : onCap ? 34 : 4;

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
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={[`Now ${amount}`, outcome, refill && `Resets ${refill}`].filter(Boolean).join(". ") || "No estimate yet"}>
        {runs.map((run, i) => (
          <g key={i}>
            {run.length > 1 && (
              <path d={`${path(run)}L${x(run[run.length - 1]?.t ?? now)} 86L${x(run[0]?.t ?? from)} 86Z`} fill="#fff" fillOpacity=".24" />
            )}
            <path d={path(run)} fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        {guess.map((run, i) => (
          <path key={i} d={path(run)} fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.8" strokeDasharray="1 4" vectorEffect="non-scaling-stroke" />
        ))}
        {top && <path d={limit ? `M56 ${y(100)}H${x(to)}` : `M${x(from)} ${y(100)}H40`} stroke="#fff" strokeOpacity=".6" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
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
        {refill && <path d={`M${x(to)} ${limit ? y(100) : 40}V86`} stroke="#fff" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
      </svg>
      {top && <span className="cap" style={{ top: `${y(100)}%`, left: `${capAt}%` }}>{top}</span>}
      <span
        className={`now${x(now) > (climbs ? 25 : 72) ? " end" : ""}${current > 80 || (!climbs && x(now) > 72 && current > 16) ? " under" : ""}`}
        style={{ left: `${x(now)}%`, top: `${y(current)}%` }}
      >
        {old ? "Last known" : "Now"}, {amount}
      </span>
      <span className="dot" style={{ left: `${x(now)}%`, top: `${y(current)}%` }} />
      <span className="cx" ref={line} />
      <div className="lbs" aria-hidden="true">
        <span>{start}</span>
        {outcome && (
          <>
            <i style={{ flexBasis: `calc(${end}% - 190px)` }} />
            <span>{outcome}</span>
          </>
        )}
        <span className="lbs-end">
          {refill}
          {wait && <span className="lbs-wait">, in {wait}</span>}
        </span>
      </div>
    </div>
  );
}
