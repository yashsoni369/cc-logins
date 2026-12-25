/**
 * The dial Yash chose: every limit in one circle. Outer ring first (5-hour,
 * week, Fable), each filled with what the user chose to see. Dollars get one
 * ring; no limit and no reading are a dotted ring, never an empty one.
 */

import { shown, toneFor, type DisplayMode, type Face } from "@/lib/notchFace";

/** Ring `index`'s shade. The quick look's small rings use the same, so they are the key. */
export function ringColour(index: number, left: number | null): string {
  const tone = toneFor(left);
  if (tone !== "ok") return `var(--${tone})`;
  return `var(--r${Math.min(index, 2) + 1})`;
}

interface ArcProps {
  centre: number;
  radius: number;
  width: number;
  /** How much of the ring is filled, 0..100. Null draws the dotted ring. */
  fill: number | null;
  colour: string;
}

export function Arc({ centre, radius, width, fill, colour }: ArcProps) {
  if (fill === null) {
    return (
      <circle cx={centre} cy={centre} r={radius} fill="none" stroke="var(--dots)" strokeWidth={2} strokeDasharray="2 4.5" />
    );
  }
  return (
    <>
      <circle cx={centre} cy={centre} r={radius} fill="none" stroke="var(--track)" strokeWidth={width} />
      {fill > 0 && (
        <circle
          className="narc"
          cx={centre}
          cy={centre}
          r={radius}
          fill="none"
          stroke={colour}
          strokeWidth={width}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${Math.max(fill, 1)} 100`}
          transform={`rotate(-90 ${centre} ${centre})`}
        />
      )}
    </>
  );
}

/** The tab's 48 px dial. Decorative: the button around it says it in words. */
export default function Rings({ face, mode }: { face: Face; mode: DisplayMode }) {
  const limits = face.limits.slice(0, 3);
  return (
    <svg width={48} height={48} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      {limits.length > 0 ? (
        limits.map((limit, index) => (
          <Arc
            key={`${limit.key}:${limit.label}`}
            centre={24}
            radius={21.5 - index * 6.2}
            width={4.4}
            fill={limit.left === null ? null : shown(limit.left, mode)}
            colour={ringColour(index, limit.left)}
          />
        ))
      ) : (
        <Arc centre={24} radius={21.5} width={4.4} fill={face.left} colour={ringColour(0, face.left)} />
      )}
    </svg>
  );
}
