import { useRef, type PointerEvent } from "react";

import type { DisplayMode } from "@/lib/displayMode";
import { planGlide, type PlanInput } from "@/lib/glideData";
import type { PlanLimit } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { clockAt, resetsText, shortWhen, shownPct } from "@/lib/words";
import type { GlidePoint } from "./Glide";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A forecast is never exact: to 5 minutes for today, to the hour for another day ("Tue, 7 PM"). */
function roughly(ms: number, five: boolean, clock: ClockFormat, now: number): string {
  const step = five ? 300_000 : 3_600_000;
  return shortWhen(Math.round(ms / step) * step, clock, now).replace(/:00(?=\u00a0\D)/, "");
}

type Verdict = { tone: "ok" | "warn" | "bad"; text: string } | null;

const MARKS = { ok: "M5 12.5l4.5 4.5L19 7.5", warn: "M12 5v9M12 18.5v.2", bad: "M6 6l12 12M18 6L6 18" };

/** One limit from its last reset to its next: the details on the left, how it went and where it is heading on the right. */
export default function LimitGraph({ limit, input, old, ended }: {
  limit: PlanLimit & { used: number };
  input: PlanInput;
  /** The reading is an old one, so nothing is forecast from it. */
  old: boolean;
  /** Signed out: nothing is used now, so nothing is forecast. */
  ended: boolean;
}) {
  const line = useRef<HTMLSpanElement>(null);
  const { clock, now, mode } = input;
  const data = planGlide(input, limit);
  const { from, to, runs, guess, current, refill } = data;
  const ahead = ended || old ? null : data.ahead;
  const five = limit.kind === "fiveHour";
  const x = (t: number) => Math.max(0, Math.min(1, (t - from) / (to - from))) * 100;
  const y = (h: number) => 100 - Math.max(0, Math.min(100, h));
  const path = (run: GlidePoint[]) => run.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(2)} ${y(p.h).toFixed(2)}`).join("");

  const out = ahead !== null && ahead.t < to;
  const verdict: Verdict =
    limit.used >= 100
      ? { tone: "bad", text: "Used up" }
      : ahead === null
        ? null
        : out
          ? { tone: "warn", text: ahead.t - now < 5 * 60_000 ? "Runs out any minute" : `Runs out ${roughly(ahead.t, five, clock, now)}` }
          : { tone: "ok", text: "Will last" };
  const resets = resetsText(limit.resetsAt, clock, now);
  const note = resets ? capital(resets) : limit.used === 0 ? "Starts when you use it" : "";
  const end = (t: number) => (five ? clockAt(t, clock) : new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric" }).format(t));
  const at = x(now);
  // The top line's word keeps clear of the line and the dot.
  const capLeft = out || current > 82;

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const t = from + ((e.clientX - box.left) / box.width) * (to - from);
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
    <div className={`lg${old ? " old" : ""}`}>
      <div className="lg-text">
        <h3>{limit.name} limit</h3>
        <p className="lg-num">
          {shownPct(limit.used, mode)}%<small> {mode}</small>
        </p>
        {!ended && note && <p className="s">{note}</p>}
        {!ended && verdict && (
          <p className={`lg-say ${verdict.tone}`}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={MARKS[verdict.tone]} />
            </svg>
            {verdict.text}
          </p>
        )}
      </div>
      <div className="lg-chart">
        <div className="lg-plot" onPointerMove={onMove} onPointerLeave={onLeave}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 0H100" stroke="#fff" strokeOpacity=".85" strokeWidth="1.5" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
            {runs.map((run, i) => (
              <g key={i}>
                <path d={`${path(run)}L${x(run[run.length - 1]?.t ?? now)} 100L${x(run[0]?.t ?? from)} 100Z`} fill="#fff" fillOpacity=".28" />
                <path d={path(run)} fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </g>
            ))}
            {guess.map((run, i) => (
              <path key={i} d={path(run)} fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.8" strokeDasharray="1 4" vectorEffect="non-scaling-stroke" />
            ))}
            {ahead && (
              <path
                className={out ? "warn" : undefined}
                d={`M${at} ${y(current)}L${x(ahead.t)} ${y(ahead.h)}`}
                fill="none"
                stroke="#fff"
                strokeWidth="2.6"
                strokeDasharray="1 7"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <path d="M0 100H100" stroke="#fff" strokeOpacity=".6" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          </svg>
          <span className={`lg-cap${capLeft ? " left" : ""}`}>{mode === "left" ? "Full" : "Limit"}</span>
          {out && ahead && <span className="lg-hit" style={{ left: `${x(ahead.t)}%`, top: `${y(ahead.h)}%` }}>!</span>}
          <span className="lg-dot" style={{ left: `${at}%`, top: `${y(current)}%` }} />
          <span className="cx" ref={line} />
        </div>
        <div className="lg-ax" aria-hidden="true">
          {refill && at > 24 && <span>{end(from)}</span>}
          <b className={at < 6 ? "first" : at > 94 ? "last" : undefined} style={{ left: `${at}%` }}>{old ? "Last known" : "Now"}</b>
          {refill && at < 82 && <span className="r">{end(to)}</span>}
        </div>
      </div>
    </div>
  );
}

/** A limit that only gets a thin line: Fable, or one Claude sent no number for. */
export function LimitBar({ limit, note, mode }: { limit: PlanLimit; note: string; mode: DisplayMode }) {
  return (
    <div className="lb">
      <b title={limit.name}>{limit.name}</b>
      <span className="mt">{limit.used !== null && <i className={limit.used >= 100 ? "bad" : undefined} style={{ width: `${shownPct(limit.used, mode)}%` }} />}</span>
      <b>{limit.used === null ? "–" : `${shownPct(limit.used, mode)}% ${mode}`}</b>
      <span>{capital(note)}</span>
    </div>
  );
}
