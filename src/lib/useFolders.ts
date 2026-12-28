import { useCallback, useEffect, useRef, useState } from "react";

import { getFolders } from "@/lib/api";
import type { FolderScan } from "@/types";

/** A repeat scan only reads dates and what changed, so it can run often. */
const EVERY_MS = 15_000;

/** The last good scan: shown at once on coming back, and kept when a later one fails. */
let last: { scan: FolderScan; at: number } | null = null;

/** One scan at a time, even when the page is left and opened again while a slow disk answers. */
let running: Promise<void> | null = null;

function look(): Promise<void> {
  running ??= getFolders()
    .then(({ data }) => {
      last = { scan: data, at: Date.now() };
    })
    .finally(() => {
      running = null;
    });
  return running;
}

/** A scan that starts now. One already under way may have read the disk before the latest change. */
const lookAfresh = (): Promise<void> => (running ? running.catch(() => {}).then(look) : look());

export interface UseFoldersResult {
  scan: FolderScan | null;
  /** When `scan` was read. */
  at: number | null;
  /** A scan someone asked for is under way; the ones in the background stay quiet. */
  scanning: boolean;
  failed: boolean;
  /** Resolves with what is there now, or null if that could not be read. */
  rescan: () => Promise<FolderScan | null>;
}

/** Shows the last scan at once, and looks again on arrival, every 15 seconds while the window shows, and when it comes back. */
export function useFolders(): UseFoldersResult {
  const [found, setFound] = useState(last);
  const [scanning, setScanning] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const show = useCallback(
    (scan: Promise<void>) =>
      scan
        .then(() => {
          if (!mounted.current) return;
          setFound(last);
          setFailed(false);
        })
        .catch(() => mounted.current && setFailed(true)),
    [],
  );

  const rescan = useCallback(async () => {
    setScanning(true);
    const before = last;
    await show(lookAfresh());
    if (mounted.current) setScanning(false);
    return last === before ? null : (last?.scan ?? null);
  }, [show]);

  useEffect(() => {
    mounted.current = true;
    const whenShown = () => {
      if (!document.hidden) void show(look());
    };
    whenShown();
    const id = window.setInterval(whenShown, EVERY_MS);
    window.addEventListener("focus", whenShown);
    document.addEventListener("visibilitychange", whenShown);
    return () => {
      mounted.current = false;
      window.clearInterval(id);
      window.removeEventListener("focus", whenShown);
      document.removeEventListener("visibilitychange", whenShown);
    };
  }, [show]);

  return { scan: found?.scan ?? null, at: found?.at ?? null, scanning, failed, rescan };
}
