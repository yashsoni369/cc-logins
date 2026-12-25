/**
 * The tray panel. Its content is `QuotaDetails`, shared with the open notch;
 * this file owns what is specific to the tray's window: closing on blur or
 * Escape, and sizing the window to its content.
 */

import { useCallback, useEffect, useMemo, useRef, type CSSProperties } from "react";

import QuotaDetails from "@/components/QuotaDetails";
import { hasBackend } from "@/lib/api";
import { NOTCH_WIDTH, useNotchMaxHeight } from "@/lib/notchLayout";
import { applyScenarioData, scenarioFromSearch } from "@/lib/notchScenarios";
import { useSettings } from "@/lib/useSettings";
import { useSizeToContent } from "@/lib/useSizeToContent";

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
      if (event.key === "Escape" && !event.defaultPrevented) void currentPopoverWindow().then((win) => win.hide());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelled = true;
      unlisten?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

function hidePopover() {
  if (hasBackend()) void currentPopoverWindow().then((win) => win.hide());
}

export default function PopoverPanel() {
  const settings = useSettings();
  const rootRef = useRef<HTMLDivElement>(null);
  const sample = useMemo(() => {
    const found = scenarioFromSearch(window.location.search);
    if (found) applyScenarioData(found);
    return found;
  }, []);
  const maxHeight = useNotchMaxHeight();
  const style = maxHeight === null ? undefined : ({ "--notch-max-h": `${maxHeight}px` } as CSSProperties);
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
  const { measure } = useSizeToContent(rootRef, { width: NOTCH_WIDTH.expanded, onSize: resizeWindow });

  return (
    <div className="ntray" ref={rootRef} style={style}>
      <QuotaDetails settings={settings} sample={sample} onCommit={measure} onClose={hidePopover} />
    </div>
  );
}
