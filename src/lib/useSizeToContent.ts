import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { hasBackend } from "@/lib/api";

/** Never shrink a window below this, so a bad measurement can't leave an invisible sliver. */
const MIN_HEIGHT = 120;

export interface SizeToContentOptions {
  /** Window width in logical px, passed through to `onSize` unchanged. */
  width: number;
  /** Called with the window size to apply whenever the content size changes. */
  onSize: (size: { width: number; height: number }) => void;
}

/**
 * Keep a window exactly as tall as its content.
 *
 * The popover lives hidden until a tray click shows it, and a hidden WebView2
 * runs no animation frames. An earlier version deferred `setSize` to
 * `requestAnimationFrame`, so content that changed while hidden never resized
 * the window, and it opened as a 2-pixel sliver (found in a Windows smoke
 * test). So: measure after every render (layout reads work while hidden),
 * apply immediately, re-measure on focus, and clamp to a sane minimum.
 *
 * The hook measures; the caller decides what applying means, so the popover
 * can resize its own window and the notch can report the height with its mode
 * instead. `onSize` fires only when the width or the height changed, and only
 * with a backend: a plain browser has no window to resize.
 */
export function useSizeToContent(
  ref: { current: HTMLDivElement | null },
  { width, onSize }: SizeToContentOptions,
) {
  const applied = useRef("");
  const latest = useRef({ width, onSize });
  latest.current = { width, onSize };

  const apply = useCallback((height: number) => {
    const next = Math.max(MIN_HEIGHT, Math.ceil(height));
    const key = `${latest.current.width}x${next}`;
    if (key === applied.current) return;
    applied.current = key;
    latest.current.onSize({ width: latest.current.width, height: next });
  }, []);

  const measure = useCallback(() => {
    const node = ref.current;
    if (node) apply(node.getBoundingClientRect().height);
  }, [ref, apply]);

  // Every commit: data arriving while hidden still resizes the window.
  useLayoutEffect(() => {
    if (hasBackend()) measure();
  });

  useEffect(() => {
    if (!hasBackend()) return;
    const node = ref.current;
    if (!node) return;
    // Late layout changes (fonts, images) with no React render behind them.
    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    // Shown again: measure fresh in case anything was missed while hidden.
    const onShown = () => {
      applied.current = "";
      measure();
    };
    window.addEventListener("focus", onShown);
    document.addEventListener("visibilitychange", onShown);
    return () => {
      observer.disconnect();
      window.removeEventListener("focus", onShown);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [ref, measure]);
}
