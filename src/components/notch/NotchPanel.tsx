/**
 * The notch window: a small dock on the screen edge in three sizes.
 *
 * - collapsed (58 px, `Tab`): the account in use as rings, the others as meters.
 * - peek (248 px, `QuickLook`): what a hover shows, read-only. Only a planned
 *   switch puts buttons on it that change anything.
 * - expanded (364 px, `QuotaView`): the full panel, shared with the tray.
 *
 * Which size the window has is decided here and reported to the backend with
 * the measured content height (`useSizeToContent` -> `notchSetMode`); the
 * backend only places the window. The notch never hides itself: Esc, the close
 * button or losing focus fold it back to collapsed.
 *
 * Growing is done in two steps so no frame is blank or cut off. The new size is
 * laid out unseen and measured while the old one stays on screen; once the
 * window has its new size the content is swapped and swells out from where the
 * old one was (`water.ts`). Folding is the reverse: the old size draws back
 * first, then the window follows. The window itself never animates.
 *
 * What it deliberately does not do: poll (the backend's poller pushes
 * snapshots), check for updates or send notifications (the main window owns
 * those), or read usage again except when asked to in the full panel.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";

import { QuotaView, SampleDataBanner, useSecondsLeft } from "@/components/QuotaDetails";
import NotchGrip from "@/components/notch/NotchGrip";
import QuickLook from "@/components/notch/QuickLook";
import Tab from "@/components/notch/Tab";
import { useNotchActions } from "@/components/notch/useNotchActions";
import { useNotchData } from "@/components/notch/useNotchData";
import {
  getNotchStatus,
  hasBackend,
  notchReady,
  notchSetMode,
  notchShowMenu,
  onNotchMenuClosed,
  onNotchPointer,
  onNotchStatus,
  openMain,
} from "@/lib/api";
import { NOTCH_WIDTH, useNotchMaxHeight } from "@/lib/notchLayout";
import { canFlow, drain, outlineNow, pour, type Outline } from "@/lib/water";
import { applyScenarioData, sampleShapeFromSearch, scenarioFromSearch } from "@/lib/notchScenarios";
import { useDaemonStatus } from "@/lib/useDaemonStatus";
import { useSettings } from "@/lib/useSettings";
import { useSnapshot } from "@/lib/useSnapshot";
import { useSizeToContent } from "@/lib/useSizeToContent";
import type { NotchMode, NotchShape, NotchStatus } from "@/types";

/** The shortest window the notch reports, in logical px. Lower than the tray's 120. */
export const NOTCH_MIN_HEIGHT = 40;

/** If the window has not said it grew by now, show the new size anyway. */
const GROW_TIMEOUT_MS = 250;

/** Pointer on the rings this long opens the peek (O3). */
export const PEEK_DELAY_MS = 120;
/**
 * How often the mounted notch repeats `notchReady()` (the heartbeat, C1b). The
 * backend gives up on a notch that is silent for nine of these (90 s).
 */
export const NOTCH_HEARTBEAT_MS = 10_000;
/** Pointer away this long folds the peek back (P-2, O3). */
export const COLLAPSE_DELAY_MS = 350;

type Timer = ReturnType<typeof setTimeout>;

// ── helpers ──────────────────────────────────────────────────────────────────

function pointerOnGrip(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".ngrip") !== null;
}

/** The quick look's clock: read fresh when it opens, then once a minute. At rest nothing ticks. */
function useLookClock(open: boolean): number {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [open]);
  return now;
}

/** Window focus lost / gained, from the DOM and (in the app) from the native window. */
function useWindowFocus(onBlur: () => void, onFocus: () => void) {
  const handlers = useRef({ onBlur, onFocus });
  handlers.current = { onBlur, onFocus };
  useEffect(() => {
    const blur = () => handlers.current.onBlur();
    const focus = () => handlers.current.onFocus();
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    if (hasBackend()) {
      void (async () => {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const off = await getCurrentWindow().onFocusChanged(({ payload }) => {
            if (payload) focus();
            else blur();
          });
          if (cancelled) off();
          else unlisten = off;
        } catch {
          // The DOM events above still cover it.
        }
      })();
    }
    return () => {
      cancelled = true;
      unlisten?.();
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
    };
  }, []);
}

// ── the panel ────────────────────────────────────────────────────────────────

export default function NotchPanel() {
  const settings = useSettings();
  const { scenario, sampleShape } = useMemo(() => {
    const found = scenarioFromSearch(window.location.search);
    if (found) applyScenarioData(found);
    return { scenario: found, sampleShape: sampleShapeFromSearch(window.location.search) };
  }, []);

  const snap = useSnapshot();
  const daemon = useDaemonStatus();

  const [mode, setModeState] = useState<NotchMode>(scenario?.mode ?? "collapsed");
  const [status, setStatus] = useState<NotchStatus | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  // What is on screen. It lags behind `mode` while the window grows.
  const [shown, setShown] = useState(mode);
  const rootRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef<HTMLDivElement>(null);
  const expandedRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode);
  const insideRef = useRef(false);
  const draggingRef = useRef(false);
  const menuHoldRef = useRef(false);
  // The window lost focus while the native menu was up: that blur was ignored, and is owed.
  const blurredInMenuRef = useRef(false);
  const autoPeekRef = useRef(false);
  // From the first touch of the grip until the backend has ended the drag, the
  // window keeps its size: a resize now would move it under the cursor (M2).
  // What was asked for meanwhile waits here, the last request of each kind.
  const holdLayoutRef = useRef(false);
  const pendingModeRef = useRef<NotchMode | null>(null);
  const pendingHeightRef = useRef<number | null>(null);
  // Set when the user folded the notch with the pointer still on it: no new peek until it leaves.
  const noPeekUntilLeaveRef = useRef(false);
  const sizeCalls = useRef(0);
  // While the notch draws back in, the window keeps the size it had.
  const foldingRef = useRef(false);
  const pourFrom = useRef<Outline | null>(null);
  const peekTimer = useRef<Timer | null>(null);
  const collapseTimer = useRef<Timer | null>(null);

  // The size is held while the grip is held (M2) and while the native menu is
  // open: it is a separate window that stays where it opened, and a notch that
  // grows or shrinks under it would no longer be what it was opened from (M6).
  const setMode = useCallback((next: NotchMode) => {
    if (holdLayoutRef.current || menuHoldRef.current) {
      pendingModeRef.current = next;
      return;
    }
    modeRef.current = next;
    setModeState(next);
  }, []);

  const sendSize = useCallback((size: NotchMode, height: number) => {
    sizeCalls.current += 1;
    notchSetMode(size, height)
      .catch(() => undefined)
      .finally(() => {
        sizeCalls.current -= 1;
      });
  }, []);

  /** Let through what a hold put off, unless another hold is still on. */
  const flushLayout = useCallback(() => {
    if (holdLayoutRef.current || menuHoldRef.current) return;
    const nextMode = pendingModeRef.current;
    const height = pendingHeightRef.current;
    pendingModeRef.current = null;
    pendingHeightRef.current = null;
    // A new mode re-renders, and the render reports its own size.
    if (nextMode !== null && nextMode !== modeRef.current) setMode(nextMode);
    else if (height !== null) sendSize(modeRef.current, height);
  }, [setMode, sendSize]);

  const clearPeekTimer = useCallback(() => {
    if (peekTimer.current !== null) clearTimeout(peekTimer.current);
    peekTimer.current = null;
  }, []);
  const clearCollapseTimer = useCallback(() => {
    if (collapseTimer.current !== null) clearTimeout(collapseTimer.current);
    collapseTimer.current = null;
  }, []);
  useEffect(
    () => () => {
      clearPeekTimer();
      clearCollapseTimer();
    },
    [clearPeekTimer, clearCollapseTimer],
  );

  // ── data ──

  const data = useNotchData(snap, settings, scenario?.phase ?? daemon.status?.phase, scenario?.loading);
  const actions = useNotchActions(settings, snap);
  const { phase } = data;
  const secondsLeft = useSecondsLeft(phase);
  const now = useLookClock(mode === "peek");
  const shape: NotchShape = sampleShape ?? status?.shape ?? "curved";
  const maxHeight = useNotchMaxHeight();

  // ── mode changes ──

  const releaseMenuHold = useCallback(() => {
    if (!menuHoldRef.current) return;
    menuHoldRef.current = false;
    flushLayout();
  }, [flushLayout]);

  // A click or a key on the notch itself means the native menu is gone: it is
  // modal, so nothing reaches the notch while it is up. These end the hold
  // first, so that the size they ask for is not put off for a menu that has
  // already closed.
  const collapse = useCallback(() => {
    releaseMenuHold();
    clearPeekTimer();
    clearCollapseTimer();
    autoPeekRef.current = false;
    noPeekUntilLeaveRef.current = insideRef.current;
    setMode("collapsed");
  }, [releaseMenuHold, clearPeekTimer, clearCollapseTimer, setMode]);

  const expand = useCallback(() => {
    releaseMenuHold();
    clearPeekTimer();
    clearCollapseTimer();
    autoPeekRef.current = false;
    setMode("expanded");
  }, [releaseMenuHold, clearPeekTimer, clearCollapseTimer, setMode]);

  const scheduleCollapse = useCallback(() => {
    if (collapseTimer.current !== null) return;
    collapseTimer.current = setTimeout(() => {
      collapseTimer.current = null;
      if (
        modeRef.current === "peek" &&
        !insideRef.current &&
        !menuHoldRef.current &&
        !draggingRef.current &&
        !autoPeekRef.current
      ) {
        setMode("collapsed");
      }
    }, COLLAPSE_DELAY_MS);
  }, [setMode]);

  /**
   * The pointer is on the notch. `onGrip` is true over the drag grip, which
   * never peeks. It only records where the pointer is: while a native menu is
   * pending or open, only that menu's own end releases the hold (R5), and the
   * recorded position is what that end reconciles with.
   */
  const pointerEnter = useCallback(
    (onGrip: boolean) => {
      insideRef.current = true;
      clearCollapseTimer();
      if (draggingRef.current) return;
      if (onGrip) {
        clearPeekTimer();
        return;
      }
      if (noPeekUntilLeaveRef.current) return;
      if (modeRef.current !== "collapsed" || peekTimer.current !== null) return;
      peekTimer.current = setTimeout(() => {
        peekTimer.current = null;
        if (modeRef.current === "collapsed" && insideRef.current && !draggingRef.current && !menuHoldRef.current) {
          setMode("peek");
        }
      }, PEEK_DELAY_MS);
    },
    [clearCollapseTimer, clearPeekTimer, setMode],
  );

  const pointerLeave = useCallback(() => {
    insideRef.current = false;
    noPeekUntilLeaveRef.current = false;
    clearPeekTimer();
    // The native menu is open over the notch: the pointer left it for the menu.
    if (menuHoldRef.current || draggingRef.current) return;
    if (modeRef.current === "peek" && !autoPeekRef.current) scheduleCollapse();
  }, [clearPeekTimer, scheduleCollapse]);

  // The countdown opens the peek by itself and keeps it open until it is over.
  const warningKind = phase?.kind === "warning";
  useEffect(() => {
    if (warningKind) {
      if (modeRef.current === "collapsed" || modeRef.current === "peek") {
        autoPeekRef.current = true;
        setMode("peek");
      }
      return;
    }
    if (autoPeekRef.current) {
      autoPeekRef.current = false;
      // The warning is over before a drag let its peek open: there is nothing to open.
      if (pendingModeRef.current === "peek") pendingModeRef.current = null;
      if (modeRef.current === "peek" && !insideRef.current && !menuHoldRef.current) setMode("collapsed");
    }
  }, [warningKind, setMode]);

  // ── native menu ──

  // Each menu has a number, so that the late failure of an old one cannot end
  // the hold of a newer one.
  const menuSeq = useRef(0);

  const showMenu = useCallback((x?: number, y?: number) => {
    const mine = ++menuSeq.current;
    menuHoldRef.current = true;
    // A blur ignored during an earlier menu is not owed to this one.
    blurredInMenuRef.current = false;
    // A hover that was about to open the peek must not do it behind the menu.
    clearPeekTimer();
    notchShowMenu(x, y).catch(() => {
      // No menu came up, so nothing will end the hold but this: settle it the
      // way the end of a menu does, since the pointer or focus may have moved
      // on while the request was on its way.
      if (mine === menuSeq.current) menuClosedRef.current();
    });
  }, [clearPeekTimer]);

  /**
   * The native menu is gone (chosen or dismissed). Nothing else says so: after
   * Esc the window may get no focus or pointer event at all, which used to
   * leave the hold set, the notch expanded or peeking with nothing to end it.
   * Settle what the hold put off: a blur that was ignored, a pointer that left.
   */
  const menuClosed = useCallback(() => {
    const blurred = blurredInMenuRef.current;
    blurredInMenuRef.current = false;
    // A focus or pointer event already ended the hold and did its own reconciling.
    if (!menuHoldRef.current) return;
    releaseMenuHold();
    if (modeRef.current === "expanded") {
      if (blurred) collapse();
    } else if (modeRef.current === "peek" && !insideRef.current && !autoPeekRef.current) {
      scheduleCollapse();
    }
  }, [releaseMenuHold, collapse, scheduleCollapse]);

  // `showMenu` is defined before `menuClosed` and calls it from a late rejection.
  const menuClosedRef = useRef(menuClosed);
  menuClosedRef.current = menuClosed;

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    showMenu(event.clientX, event.clientY);
  };

  // ── window focus, Esc, backend events ──

  useWindowFocus(
    () => {
      // In a plain browser (sample data) the page loses focus all the time, and
      // a scenario would fold itself away: only the app's window folds on blur.
      if (!hasBackend()) return;
      if (menuHoldRef.current) {
        blurredInMenuRef.current = true;
        return;
      }
      if (modeRef.current === "expanded") collapse();
    },
    () => {
      // Focus is back, so no blur is owed. It does not end a menu's hold (R5):
      // that is the menu's own end, which reconciles with what was recorded.
      blurredInMenuRef.current = false;
    },
  );

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (modeRef.current !== "collapsed") collapse();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [collapse]);

  useEffect(() => {
    let active = true;
    const offs: Array<() => void> = [];
    getNotchStatus()
      .then(({ data, live }) => {
        if (!active) return;
        setStatus(data);
        setOffset(data.offset);
        if (live && !scenario && sizeCalls.current === 0) setMode(data.mode);
      })
      .catch(() => undefined);
    const listen = (subscribe: () => Promise<() => void>) => {
      subscribe()
        .then((off) => {
          if (active) offs.push(off);
          else off();
        })
        .catch(() => undefined);
    };
    listen(() =>
      onNotchStatus((next) => {
        if (!active) return;
        setStatus(next);
        setOffset(next.offset);
        // A reply to our own resize is not news; anything else is.
        if (sizeCalls.current === 0 && !foldingRef.current && next.mode !== modeRef.current) setMode(next.mode);
      }),
    );
    // macOS only: a window of an inactive app gets no hover events of its own.
    listen(() =>
      onNotchPointer(({ inside, overGrip }) => {
        if (!active) return;
        // The grip never opens the peek, here as in the DOM events (M4).
        if (inside) pointerEnter(overGrip === true);
        else pointerLeave();
      }),
    );
    listen(() =>
      onNotchMenuClosed(() => {
        if (active) menuClosed();
      }),
    );
    return () => {
      active = false;
      offs.forEach((off) => off());
    };
  }, [scenario, setMode, pointerEnter, pointerLeave, menuClosed]);

  // The interactive UI is up: tell the backend, which keeps the tray icon until
  // it hears this, and keep telling it while the UI stays mounted. The backend
  // hides the tray only while these beats keep coming, so a page that dies after
  // drawing cannot leave a frozen notch as the only way into the app (C1b).
  // This is the one timer that runs at rest, by the owner's decision; it is
  // cleared on unmount, so it never outlives the UI it vouches for.
  //
  // A window shown again is not evidence that its page is alive (a page hidden
  // for minutes may have had its timers suspended), so the backend waits for a
  // beat after a show. A page that is alive answers at once: it beats when it
  // becomes visible, instead of at the next tick (R3).
  useEffect(() => {
    const beat = () => {
      notchReady().catch(() => undefined);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") beat();
    };
    beat();
    const timer = setInterval(beat, NOTCH_HEARTBEAT_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // ── size ──

  // Growing waits for the window. Folding draws back first, and the window follows.
  const growing = NOTCH_WIDTH[mode] > NOTCH_WIDTH[shown];
  const folding = NOTCH_WIDTH[mode] < NOTCH_WIDTH[shown] && shape === "curved" && canFlow();
  const visible = growing || folding ? shown : mode;
  const place = offset ?? 0.5;
  foldingRef.current = folding;

  const reportSize = useCallback(
    ({ height }: { width: number; height: number }) => {
      if (holdLayoutRef.current || menuHoldRef.current || foldingRef.current) {
        pendingHeightRef.current = height;
        return;
      }
      pendingHeightRef.current = null;
      sendSize(mode, height);
    },
    [mode, sendSize],
  );
  const { measure } = useSizeToContent(rootRef, {
    width: NOTCH_WIDTH[mode],
    onSize: reportSize,
    minHeight: NOTCH_MIN_HEIGHT,
  });

  useLayoutEffect(() => {
    const big = shownRef.current;
    const small = rootRef.current;
    if (!folding || !big || !small) return;
    const top = Math.max(0, big.offsetHeight - small.offsetHeight) * place;
    const flow = drain(big, { top, bottom: top + small.offsetHeight, width: small.offsetWidth }, () => flushSync(() => setShown(mode)));
    // Opened again before it was closed: it swells out from where it had got to.
    return () => {
      if (NOTCH_WIDTH[modeRef.current] >= NOTCH_WIDTH[shown]) flow.undo();
    };
  }, [folding, mode, shown, place]);

  // The size put off while it was drawing back.
  useLayoutEffect(() => {
    if (!folding) flushLayout();
  }, [folding, flushLayout]);

  useLayoutEffect(() => {
    if (!growing) {
      if (shown !== mode && !folding) setShown(mode);
      return;
    }
    const swap = () => {
      const before = shownRef.current;
      const node = rootRef.current;
      // The new size opens from exactly where the old one stood.
      if (node && before) pourFrom.current = outlineNow(before, Math.max(0, node.offsetHeight - before.offsetHeight) * place);
      setShown(mode);
    };
    if (!hasBackend()) {
      swap();
      return;
    }
    const grown = () => {
      const wanted = Math.min(rootRef.current?.offsetHeight ?? 0, window.screen?.availHeight ?? Infinity);
      // Half a logical pixel is lost to rounding on scaled displays.
      return window.innerWidth >= NOTCH_WIDTH[mode] - 2 && window.innerHeight >= wanted - 2;
    };
    const onResize = () => {
      // Before this frame paints: the first frame at the new size has the new content.
      if (grown()) flushSync(swap);
    };
    window.addEventListener("resize", onResize);
    const late = setTimeout(swap, GROW_TIMEOUT_MS);
    if (grown()) swap();
    return () => {
      window.removeEventListener("resize", onResize);
      clearTimeout(late);
    };
  }, [growing, folding, mode, shown, place]);

  useLayoutEffect(() => {
    const from = pourFrom.current;
    pourFrom.current = null;
    const node = rootRef.current;
    if (!from || !node || !canFlow()) return;
    if (shape === "curved") pour(node, from);
    // Only an opening lets the content float in, not a row or card replaced later.
    node.dataset.opening = "";
    const done = setTimeout(() => delete node.dataset.opening, 700);
    return () => clearTimeout(done);
  }, [shown, shape]);

  /** The backend has ended the drag and saved the position: let the held layout through. */
  const settleLayout = useCallback(() => {
    holdLayoutRef.current = false;
    flushLayout();
  }, [flushLayout]);

  // A keyboard opens the full panel: put focus inside it, so Tab starts at its top.
  useEffect(() => {
    if (visible === "expanded") expandedRef.current?.focus({ preventScroll: true });
  }, [visible]);

  // ── actions ──

  const openAddAccount = useCallback(() => void openMain("home").catch(() => undefined), []);

  const onExpandedKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const container = expandedRef.current;
    const target = event.target as HTMLElement;
    if (!container || target !== container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".ngo"));
    event.preventDefault();
    // From here on the list moves the focus itself.
    rows[event.key === "ArrowDown" ? 0 : rows.length - 1]?.focus();
  };

  const grabbed = (isDragging: boolean) => {
    if (isDragging) holdLayoutRef.current = true;
    draggingRef.current = isDragging;
    setDragging(isDragging);
    if (isDragging) {
      clearPeekTimer();
      clearCollapseTimer();
    } else if (!insideRef.current && modeRef.current === "peek") {
      scheduleCollapse();
    }
  };

  const hover = (event: { target: EventTarget | null }) => pointerEnter(pointerOnGrip(event.target));

  const makeRoom = useCallback(
    (extra: number, then: () => void) => {
      const node = rootRef.current;
      const room = Math.min(extra, (maxHeight ?? Infinity) - (node?.offsetHeight ?? 0));
      if (!node || !hasBackend() || room <= 0) {
        then();
        return;
      }
      const wanted = node.offsetHeight + room;
      const finish = () => {
        window.removeEventListener("resize", onResize);
        clearTimeout(late);
        flushSync(then);
      };
      const onResize = () => {
        if (window.innerHeight >= wanted - 2) finish();
      };
      const late = setTimeout(finish, GROW_TIMEOUT_MS);
      window.addEventListener("resize", onResize);
      // The dock's spacers take up the new room, so the notch itself stays where it is.
      reportSize({ width: NOTCH_WIDTH.expanded, height: Math.ceil(wanted) });
    },
    [maxHeight, reportSize],
  );

  const view = (size: NotchMode) => {
    if (size === "collapsed") {
      return (
        <Tab
          accounts={data.accounts}
          active={data.active}
          mode={data.mode}
          countFable={data.countFable}
          secondsLeft={secondsLeft}
          needsRepair={phase?.kind === "recoveryRequired"}
          state={data.state}
          unlisted={data.unlisted !== null}
          onExpand={expand}
          onOpenAdd={openAddAccount}
        />
      );
    }
    if (size === "peek") {
      return (
        <QuickLook
          data={data}
          actions={actions}
          secondsLeft={secondsLeft}
          now={now}
          onExpand={expand}
          onOpenAdd={openAddAccount}
          onRetry={() => void snap.refresh()}
          onSignIn={openAddAccount}
        />
      );
    }
    return (
      <div className="nfull" ref={expandedRef} tabIndex={-1} onKeyDown={onExpandedKeyDown}>
        <QuotaView
          surface="notch"
          data={data}
          actions={actions}
          secondsLeft={secondsLeft}
          settingsReady={settings.settings !== null}
          onCommit={measure}
          onClose={collapse}
          makeRoom={makeRoom}
          onRetry={() => void snap.refresh()}
        />
      </div>
    );
  };

  const maxStyle = maxHeight === null ? undefined : ({ "--notch-max-h": `${maxHeight}px` } as CSSProperties);

  return (
    <>
      {!hasBackend() && (
        <div className="notch-sample">
          <SampleDataBanner />
        </div>
      )}
      {/* The spacers keep the notch at its own height on screen while the window is still the other size. */}
      <div className="ndock" style={maxStyle}>
        <span style={{ flexGrow: place }} />
        {(growing || folding ? [shown, mode] : [mode]).map((size) => (
          <div
            key={size}
            className={`notch${dragging ? " is-dragging" : ""}${size !== visible ? " is-waiting" : ""}`}
            ref={(node) => {
              if (size === mode) rootRef.current = node ?? rootRef.current;
              if (size === visible) shownRef.current = node ?? shownRef.current;
            }}
            data-mode={size}
            data-shape={shape}
            aria-hidden={size !== visible || undefined}
            onPointerEnter={hover}
            onPointerOver={hover}
            onPointerMove={hover}
            onPointerLeave={pointerLeave}
            onContextMenu={onContextMenu}
          >
            <span className="notch-shoulder is-top" aria-hidden="true" />
            <div className="notch-shell">
              {view(size)}
              {size === visible && (
                <NotchGrip
                  offset={offset}
                  onDraggingChange={grabbed}
                  onOffsetChange={setOffset}
                  onDragSettled={settleLayout}
                />
              )}
              {size !== visible && <div className="ngrip" />}
            </div>
            <span className="notch-shoulder is-bottom" aria-hidden="true" />
          </div>
        ))}
        <span style={{ flexGrow: 1 - place }} />
      </div>
    </>
  );
}
