import { useCallback, useEffect, useRef, useState } from "react";

import { getFolders } from "@/lib/api";
import type { FolderScan } from "@/types";

const EVERY_MS = 60_000;

/** The last scan, kept so coming back to the page shows it at once. */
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

export interface UseFoldersResult {
  scan: FolderScan | null;
  /** When `scan` was read. */
  at: number | null;
  scanning: boolean;
  failed: boolean;
  rescan: () => void;
}

/** Looks for folders on arrival, every minute while the window shows, and when it comes back to the front. */
export function useFolders(): UseFoldersResult {
  const [found, setFound] = useState(last);
  const [scanning, setScanning] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);

  const rescan = useCallback(() => {
    setScanning(true);
    look()
      .then(() => {
        if (!mounted.current) return;
        setFound(last);
        setFailed(false);
      })
      .catch(() => mounted.current && setFailed(true))
      .finally(() => mounted.current && setScanning(false));
  }, []);

  useEffect(() => {
    mounted.current = true;
    const whenShown = () => {
      if (!document.hidden) rescan();
    };
    whenShown();
    const id = window.setInterval(whenShown, EVERY_MS);
    window.addEventListener("focus", whenShown);
    return () => {
      mounted.current = false;
      window.clearInterval(id);
      window.removeEventListener("focus", whenShown);
    };
  }, [rescan]);

  return { scan: found?.scan ?? null, at: found?.at ?? null, scanning, failed, rescan };
}
