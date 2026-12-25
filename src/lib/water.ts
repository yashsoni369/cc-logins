/**
 * The widget opens like a drop pulled out of the screen edge: its middle comes
 * first, its corners follow, and the surface ripples once before it is still.
 * It never reaches past its final outline, because the window ends there.
 */

/** An outline inside the widget: from `top` to `bottom`, reaching `width` in from the screen edge. */
export interface Outline {
  top: number;
  bottom: number;
  width: number;
  /** Caught mid-movement: how far it really reaches, `y` pixels below `top`. */
  drawn?: (y: number) => number;
}

const SHOULDER = 16;
const CORNER = 22;
const OPEN_MS = 760;
export const FOLD_MS = 230;
/** The middle arrives after this long, the corners this much later. */
const ARRIVE_MS = 190;
const LAG_MS = 110;
/** How far the surface sinks back after it arrives. Less than the panel's padding, so no words are cut. */
const RIPPLE_PX = 8;

/** False where nothing should move: reduced motion, a hidden window, or no way to animate. */
export const canFlow = () =>
  typeof Element.prototype.animate === "function" && !document.hidden && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** How far the outline reaches in from the screen edge at height `y`. */
function reach(y: number, { top, bottom, width, drawn }: Outline): number {
  const edge = Math.min(y - top, bottom - y);
  if (edge <= 0) return 0;
  if (drawn) return drawn(y - top);
  if (edge < SHOULDER) return SHOULDER - Math.sqrt(SHOULDER ** 2 - edge ** 2);
  const inner = edge - SHOULDER;
  return inner >= CORNER ? width : width - CORNER + Math.sqrt(CORNER ** 2 - (CORNER - inner) ** 2);
}

/** The widget as it is drawn this moment, `top` pixels down: its own outline, or wherever a movement has got to. */
export function outlineNow(node: HTMLElement, top = 0): Outline {
  const width = node.offsetWidth;
  const outline = { top, bottom: top + node.offsetHeight, width };
  const points = Array.from(getComputedStyle(node).clipPath.matchAll(/L\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/g), (m) => ({ y: Number(m[2]), x: width - Number(m[1]) }));
  if (points.length < 2) return outline;
  const drawn = (y: number) => {
    const next = points.findIndex((p) => p.y >= y);
    const b = points[next];
    const a = points[next - 1];
    if (!a || !b) return 0;
    return b.y === a.y ? b.x : a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
  };
  return { ...outline, drawn };
}

/** The same outline with its corners melted away: what a drop looks like on the move. */
function soft(y: number, outline: Outline): number {
  let sum = 0;
  let weight = 0;
  for (let d = -60; d <= 60; d++) {
    const w = Math.exp(-((d / 26) ** 2));
    sum += w * reach(y + d, outline);
    weight += w;
  }
  return sum / weight;
}

/** Heights to draw at: every few pixels, and closer together around the corners of both outlines. */
function heights(outlines: Outline[]): number[] {
  const { bottom } = outlines[0]!;
  const ys = new Set<number>([0, bottom]);
  for (let y = 0; y < bottom; y += 5) ys.add(y);
  for (const o of outlines) {
    for (let d = 0; d <= SHOULDER + CORNER; d++) ys.add(o.top + d).add(o.bottom - d);
    // Both sides of the step where the shoulder meets the corner.
    for (const d of [SHOULDER - 0.01, SHOULDER]) ys.add(o.top + d).add(o.bottom - d);
  }
  return [...ys].filter((y) => y >= 0 && y <= bottom).sort((a, b) => a - b);
}

function frames(full: Outline, small: Outline, ms: number, at: (t: number, far: number, travel: number) => number, melt: (t: number) => number): Keyframe[] {
  const middle = (small.top + small.bottom) / 2;
  const half = Math.max(middle, full.bottom - middle, 1);
  const points = heights([full, small]).map((y) => {
    const to = reach(y, full);
    return { y, to, hard: Math.min(to, reach(y, small)), round: Math.min(to, soft(y, small)), far: Math.min(1, Math.abs(y - middle) / half) };
  });
  const count = Math.ceil(ms / 20);
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = (i / count) * ms;
    const round = Math.min(1, Math.max(0, melt(t)));
    const line = points.map((p) => {
      const from = p.hard + (p.round - p.hard) * round;
      return `L${(full.width - from - (p.to - from) * at(t, p.far, p.to - from)).toFixed(1)} ${p.y.toFixed(1)}`;
    });
    return { clipPath: `path("M${full.width} 0${line.join("")}L${full.width} ${full.bottom}Z")` };
  });
}

/** Swell from `small` to the widget's own size. */
export function pour(node: HTMLElement, small: Outline): void {
  const full = { top: 0, bottom: node.offsetHeight, width: node.offsetWidth };
  const keyframes = frames(full, small, OPEN_MS, (t, far, travel) => {
    const since = Math.max(0, t - LAG_MS * far ** 1.5);
    const calm = Math.max(1, Math.log(Math.max(travel, 1) / RIPPLE_PX)) / (2 * ARRIVE_MS);
    return 1 - Math.exp(-calm * since) * Math.cos((Math.PI * since) / (2 * ARRIVE_MS)) ** 2;
  }, (t) => t / 25);
  node.animate(keyframes, { duration: OPEN_MS });
}

/** Draw back into `small`. The caller swaps in the small size at `onDone`, or calls `undo` to swell out again from there. */
export function drain(node: HTMLElement, small: Outline, onDone: () => void): { undo: () => void } {
  const keyframes = frames(outlineNow(node), small, FOLD_MS, (t, far) => {
    const lag = 60 * (1 - far ** 2);
    const u = Math.min(1, Math.max(0, (t - lag) / (FOLD_MS - 60)));
    return 1 - u * u * (3 - 2 * u);
  }, (t) => (FOLD_MS - t) / 30);
  const shape = node.animate(keyframes, { duration: FOLD_MS, fill: "forwards" });
  const words = node.querySelector(".notch-shell")?.firstElementChild?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FOLD_MS / 2, fill: "forwards" });
  // A window that stops drawing never finishes an animation.
  const late = setTimeout(onDone, FOLD_MS + 150);
  shape.onfinish = onDone;
  return {
    undo: () => {
      clearTimeout(late);
      shape.onfinish = null;
      const from = outlineNow(node);
      shape.cancel();
      words?.reverse();
      pour(node, from);
    },
  };
}
