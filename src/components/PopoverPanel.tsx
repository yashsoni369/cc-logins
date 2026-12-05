/**
 * Tray popover. The quota content is `QuotaDetails`, shared with the expanded
 * notch; this file owns what is specific to the popover window: dismissing on
 * blur or Escape, and sizing the window to its content.
 */

import { useCallback, useEffect, useRef } from "react";

import QuotaDetails from "@/components/QuotaDetails";
import { hasBackend } from "@/lib/api";
import { useSettings } from "@/lib/useSettings";
import { useSizeToContent } from "@/lib/useSizeToContent";
import { useTheme } from "@/lib/useTheme";

async function currentPopoverWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow();
}

function useDismissOnBlurOrEscape() {
  useEffect(() => {
    if (!hasBackend()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const win = await currentPopoverWindow();
      const off = await win.onFocusChanged(({ payload: focused }) => {
        if (!focused) void win.hide();
      });
      if (cancelled) off();
      else unlisten = off;
    })();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void currentPopoverWindow().then((win) => win.hide());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelled = true;
      unlisten?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

const POPOVER_WIDTH = 364;

export default function PopoverPanel() {
  const settings = useSettings();
  const rootRef = useRef<HTMLDivElement>(null);
  useTheme(settings);
  useDismissOnBlurOrEscape();

  const resizeWindow = useCallback(({ width, height }: { width: number; height: number }) => {
    void (async () => {
      const [win, { LogicalSize }] = await Promise.all([
        currentPopoverWindow(),
        import("@tauri-apps/api/window"),
      ]);
      await win.setSize(new LogicalSize(width, height));
    })();
  }, []);
  // `QuotaDetails` owns the content and its own state: it calls `measure` after
  // each of its commits, which this component's own layout effect cannot see.
  const { measure } = useSizeToContent(rootRef, { width: POPOVER_WIDTH, onSize: resizeWindow });

  return <QuotaDetails settings={settings} rootRef={rootRef} onCommit={measure} />;
}
