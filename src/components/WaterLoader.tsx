import { useId } from "react";

const WAVE = `M-44 22q11 -5 22 0${"t22 0".repeat(5)}V64H-44Z`;

/** A small glass that fills and empties while something is being read. The words beside it say what. */
export default function WaterLoader({ size = 44 }: { size?: number }) {
  const glass = useId();
  return (
    <svg className="water" width={size} height={size} viewBox="0 0 44 44" aria-hidden="true" focusable="false">
      <clipPath id={glass}>
        <circle cx="22" cy="22" r="16.5" />
      </clipPath>
      <circle cx="22" cy="22" r="20" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2.5" />
      <g clipPath={`url(#${glass})`} fill="currentColor">
        <g className="water-level">
          <path className="water-wave is-back" d={WAVE} fillOpacity=".35" />
          <path className="water-wave" d={WAVE} fillOpacity=".8" />
        </g>
      </g>
    </svg>
  );
}
