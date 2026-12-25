/**
 * How wide the notch is in each size, and how tall its content may be.
 *
 * The backend never makes the window taller than the primary monitor's work
 * area less `EDGE_MARGIN` (8 logical px) above and below (`notch_rect` in
 * src-tauri/src/notch.rs). The page has to stay inside that too, or its
 * bottom (the footer and the drag grip) is cut off by a window that is shorter
 * than the content: so it takes the same cap and lets the account list give
 * way (`notch.css`).
 *
 * The window's own height cannot stand in for the cap: it is whatever the
 * content last asked for, so a cap taken from it would never let the notch
 * grow. The screen's available height can: it is the work area.
 */

import { useEffect, useState } from "react";

import type { NotchMode } from "@/types";

/** Window width per size, in logical px. Mirrors `WIDTH_*` in src-tauri/src/notch.rs. */
export const NOTCH_WIDTH: Readonly<Record<NotchMode, number>> = { collapsed: 58, peek: 248, expanded: 364 };

/** Logical px kept clear above and below the notch. Mirrors `EDGE_MARGIN` in notch.rs. */
export const EDGE_MARGIN_PX = 8;

/** The tallest the notch may be for a work area `availHeight` px tall, or null if that is unknown. */
export function notchMaxHeight(availHeight: number | undefined): number | null {
  if (availHeight === undefined || !Number.isFinite(availHeight) || availHeight <= 0) return null;
  return Math.max(1, Math.floor(availHeight - 2 * EDGE_MARGIN_PX));
}

function readMaxHeight(): number | null {
  return notchMaxHeight(typeof window === "undefined" ? undefined : window.screen?.availHeight);
}

/** The cap for this screen, kept current when the screen's size or scale changes. */
export function useNotchMaxHeight(): number | null {
  const [max, setMax] = useState(readMaxHeight);
  useEffect(() => {
    const update = () => setMax(readMaxHeight());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return max;
}
