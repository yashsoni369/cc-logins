import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { hasBackend } from "@/lib/api";

/**
 * Never shrink a window below this, so a bad measurement can't leave an
 * invisible sliver. A window whose content is legitimately shorter (the
 * notch's single ring) passes its own, lower `minHeight`.
 */
const MIN_HEIGHT = 120;

export interface SizeToContentOptions {
  /** Window width in logical px, passed through to `onSize` unchanged. */
  width: number;
  /** Called with the window size to apply whenever the content size changes. */
  onSize: (size: { width: number; height: number }) => void;
  /** The smallest height to report, in logical px. Defaults to 120. */
  minHeight?: number;
}

/**
 * Keep a window exactly as tall as its content.
 *
 * The popover lives hidden until a tray click shows it, and a hidden WebView2
 * runs no animation frames. An earlier version deferred `setSize` to
 * `requestAnimationFrame`, so content that changed while hidden never resized
 * the window, and it opened as a 2-pixel sliver (found in a Windows smoke
 * test). So: measure after every commit (layout reads work while hidden),
 * apply immediately, re-measure on focus, and clamp to a sane minimum.
 *
 * The hook measures; the caller decides what applying means, so the popover
 * can resize its own window and the notch can report the height with its mode
 * instead. `onSize` fires only when the width or the height changed, and only
 * with a backend: a plain browser has no window to resize.
 *
 * Two things the hook cannot see by itself, and what it does about them:
 *
 * - A child of the measured element can change its own state (a banner, an
 *   error line) without the component that owns `ref` committing. The hook
 *   returns `measure`: the component that renders the content calls it from a
 *   layout effect of its own, so every commit that can change the height is
 *   measured at once, not on the next frame.
 * - The measured element can be replaced (a loading root swapped for the loaded
 *   one). The resize observer follows `ref.current` at every measurement, so it
 *   never keeps watching a node that has left the page.
 */
export function useSizeToContent(
  ref: { current: HTMLDivElement | null },
  { width, onSize, minHeight = MIN_HEIGHT }: SizeToContentOptions,
): { measure: () => void } {
  const applied = useRef("");
  const latest = useRef({ width, onSize, minHeight });
  latest.current = { width, onSize, minHeight };
  const observed = useRef<{ node: Element; observer: ResizeObserver } | null>(null);

  const apply = useCallback((height: number) => {
    const next = Math.max(latest.current.minHeight, Math.ceil(height));
    const key = `${latest.current.width}x${next}`;
    if (key === applied.current) return;
    applied.current = key;
    latest.current.onSize({ width: latest.current.width, height: next });
  }, []);

  const measure = useCallback(() => {
    const node = ref.current;
    // One that has just left the page has no height; the commit measures its successor.
    if (!hasBackend() || (node && !node.isConnected)) return;
    // Late layout changes (fonts, images) with no React render behind them.
    if (observed.current?.node !== node) {
      observed.current?.observer.disconnect();
      observed.current = null;
      if (node && typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(() => {
          const current = ref.current;
          if (current) apply(current.getBoundingClientRect().height);
        });
        observer.observe(node);
        observed.current = { node, observer };
      }
    }
    if (node) apply(node.getBoundingClientRect().height);
  }, [ref, apply]);

  // Every commit of the owner: data arriving while hidden still resizes the window.
  useLayoutEffect(() => {
    measure();
  });

  useEffect(() => {
    if (!hasBackend()) return;
    // Shown again: measure fresh in case anything was missed while hidden.
    const onShown = () => {
      applied.current = "";
      measure();
    };
    window.addEventListener("focus", onShown);
    document.addEventListener("visibilitychange", onShown);
    return () => {
      observed.current?.observer.disconnect();
      observed.current = null;
      window.removeEventListener("focus", onShown);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [measure]);

  return { measure };
}
