import type { Slot } from "@/lib/usageView";

/** Splits at every slot nobody measured, so a gap stays a gap. */
function runs(slots: Slot[]): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let open = false;
  slots.forEach((slot, i) => {
    if (slot.peak === null) {
      open = false;
      return;
    }
    if (!open) out.push([]);
    open = true;
    out[out.length - 1]?.push([((i + 0.5) / slots.length) * 100, 100 - slot.peak]);
  });
  return out;
}

const path = (run: Array<[number, number]>) => run.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(1)}`).join("");

/** How much of an account was used over time. Taller is more. */
export default function AreaLine({ slots, against, line }: { slots: Slot[]; against?: Slot[]; line?: number }) {
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {runs(slots).map((run, i) => {
        const [first, last] = [run[0], run[run.length - 1]];
        if (!first || !last) return null;
        // One lone reading still shows, as a short stub.
        const pts: Array<[number, number]> = run.length === 1 ? [[first[0] - 0.5, first[1]], [first[0] + 0.5, first[1]]] : run;
        return (
          <g key={i}>
            <path d={`${path(pts)}L${pts[pts.length - 1]?.[0]} 100L${pts[0]?.[0]} 100Z`} fill="var(--fg)" fillOpacity=".2" />
            <path d={path(pts)} fill="none" stroke="var(--fg)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </g>
        );
      })}
      {against &&
        runs(against).map((run, i) => (
          <path key={`a${i}`} d={path(run)} fill="none" stroke="var(--ink)" strokeWidth="1.5" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
        ))}
      {line !== undefined && <path d={`M0 ${100 - line}H100`} stroke="var(--mute)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
