/**
 * The notch window: a small dock on the screen edge in three sizes.
 *
 * - collapsed (44 px): a column of usage rings, nothing else.
 * - peek (248 px): what a hover shows, a read-only glance with names and reset
 *   times. Its rows are not buttons, so a stray mouse pass can never switch
 *   accounts.
 * - expanded (364 px): the popover's content (`QuotaView`, fed with this
 *   panel's own snapshot) under a head with the way out to the main window and
 *   the menu.
 *
 * Which size the window has is decided here and reported to the backend with
 * the measured content height (`useSizeToContent` -> `notchSetMode`); the
 * backend only places the window. The notch never hides itself: Esc, the
 * collapse button or losing focus fold it back to collapsed.
 *
 * What it deliberately does not do: poll (the backend's poller pushes
 * snapshots), check for updates or send notifications (the main window owns
 * those), or refresh usage except from the Refresh button in the expanded view.
 * Opening and closing it asks for no snapshot: the one it holds is passed down.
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

import { QuotaView, SampleDataBanner } from "@/components/QuotaDetails";
import UsageRing from "@/components/UsageRing";
import PlanBadge from "@/components/PlanBadge";
import NotchGrip from "@/components/notch/NotchGrip";
import NotchHead from "@/components/notch/NotchHead";
import {
  getNotchStatus,
  hasBackend,
  IpcError,
  notchReady,
  notchSetMode,
  notchShowMenu,
  onNotchMenuClosed,
  onNotchPointer,
  onNotchStatus,
  openMain,
  switchAccount,
} from "@/lib/api";
import { DisplayModeProvider } from "@/lib/displayMode";
import { useNotchMaxHeight } from "@/lib/notchLayout";
import { applyScenarioData, sampleShapeFromSearch, scenarioFromSearch } from "@/lib/notchScenarios";
import { NOTCH_ROWS, ringSlots } from "@/lib/notchSlots";
import { formatCountdown } from "@/lib/time";
import { useDaemonStatus } from "@/lib/useDaemonStatus";
import { useSettings, type UseSettingsResult } from "@/lib/useSettings";
import { useSnapshot } from "@/lib/useSnapshot";
import { useSizeToContent } from "@/lib/useSizeToContent";
import { useTheme } from "@/lib/useTheme";
import {
  accountUtilisation,
  ageLabel,
  apiSpendLine,
  apiSpendShort,
  bindingWindow,
  bindingWindows,
  displayName,
  isApiAccount,
  ringUsd,
  type Account,
  type DaemonPhase,
  type NotchMode,
  type NotchShape,
  type NotchStatus,
  type UsageWindow,
} from "@/types";

/** Window width per size, in logical px. Mirrors `WIDTH_*` in src-tauri/src/notch.rs. */
const WIDTH: Readonly<Record<NotchMode, number>> = { collapsed: 44, peek: 248, expanded: 364 };

/**
 * The shortest window the notch reports, in logical px: the grip and one row
 * is 52. The popover's 120 would make a one-ring notch's window taller than
 * its shell, and the macOS grip zone, which goes by the shell, would be found
 * away from where the grip is drawn (R4).
 */
export const NOTCH_MIN_HEIGHT = 40;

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

const WINDOW_WORD: Readonly<Record<string, string>> = {
  "5h": "5-hour",
  "7d": "7-day",
  spend: "monthly spend",
};

/** The window that gates the account, with its short label. Null when unknown. */
function binding(account: Account): { label: string; pct: number; window: UsageWindow } | null {
  const window = bindingWindow(account.usage);
  if (!window) return null;
  const label = bindingWindows(account.usage).find(([, pct]) => pct === window.pct)?.[0] ?? "5h";
  return { label, pct: window.pct, window };
}

function needsRelogin(account: Account): boolean {
  return (
    account.usageStatus === "reloginrequired" ||
    account.usageStatus === "expired" ||
    account.usageStatus === "foreigncredential"
  );
}

function isHeldOut(account: Account): boolean {
  return account.usageStatus === "disabled";
}

/** "14m" for a reading that old, or "" when the age is unknown. Shown after "stale". */
function staleAge(account: Account): string {
  return ageLabel(account.usageAgeSeconds)?.replace(/ old$/, "") ?? "";
}

function isStale(account: Account): boolean {
  return account.usageStatus === "stale";
}

/** One spoken name per ring: "naim, active, 61 % of the 5-hour window used, near limit". */
function describeAccount(account: Account, active: boolean): string {
  const name = displayName(account);
  let text = active ? `${name}, active` : name;
  if (needsRelogin(account)) return `${text}, needs a fresh sign-in`;
  if (isHeldOut(account)) text += ", held out of rotation";
  if (isApiAccount(account)) return `${text}, API key, ${apiSpendLine(account.billing)}`;
  const gate = binding(account);
  if (!gate) return `${text}, usage could not be read`;
  text += `, ${Math.round(gate.pct)}% of the ${WINDOW_WORD[gate.label] ?? gate.label} window used`;
  if (gate.pct >= 90) text += ", at limit";
  else if (gate.pct >= 75) text += ", near limit";
  if (isStale(account)) text += `, reading ${staleAge(account) || "old"} old`;
  return text;
}

/** The binding window's reset, recomputed locally; backend strings are the fallback. */
function resetText(window: UsageWindow, now: number): string | null {
  return formatCountdown(window.resetsAt, now) ?? window.countdown ?? window.clock ?? null;
}

function pointerOnGrip(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".ngrip") !== null;
}

/**
 * The clock the countdowns read.
 *
 * Every second while a warning counts down. Otherwise only while the peek is
 * open, once a minute: the peek is the one view here that shows reset times
 * from it, and those have minute resolution. It is read fresh, before paint,
 * the moment either starts, so a peek opened long after launch never counts
 * from the app's start. At rest nothing ticks (P-1).
 */
function useNotchClock(everySecond: boolean, peekOpen: boolean): number {
  const [now, setNow] = useState(Date.now);
  const running = everySecond || peekOpen;
  useLayoutEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everySecond ? 1000 : 60_000);
    return () => clearInterval(timer);
  }, [running, everySecond]);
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

// ── rings ────────────────────────────────────────────────────────────────────

function AccountRing({ account, active, size }: { account: Account; active: boolean; size: number }) {
  const label = describeAccount(account, active);
  if (needsRelogin(account)) {
    return (
      <span className="nring-relogin" role="img" aria-label={label} style={{ width: size, height: size }}>
        !
      </span>
    );
  }
  return (
    <UsageRing
      pct={accountUtilisation(account)}
      text={isApiAccount(account) ? (account.billing ? ringUsd(account.billing.monthToDateUsd) : "API") : undefined}
      stale={isStale(account)}
      size={size}
      label={label}
    />
  );
}

// ── the three sizes ──────────────────────────────────────────────────────────

interface CollapsedProps {
  accounts: Account[];
  activeNumber: number | null;
  phase: DaemonPhase | undefined;
  secondsLeft: number | null;
  loading: boolean;
  empty: boolean;
  failed: boolean;
  onExpand: () => void;
  onOpenAdd: () => void;
}

function CollapsedView({
  accounts,
  activeNumber,
  phase,
  secondsLeft,
  loading,
  empty,
  failed,
  onExpand,
  onOpenAdd,
}: CollapsedProps) {
  if (empty) {
    return (
      <button
        type="button"
        className="notch-hit"
        aria-label="CC Logins: no accounts yet. Open the app to add one."
        title="No accounts yet — open the app to add one."
        onClick={onOpenAdd}
      >
        <span className="nrow">
          <span className="mark" />
          <span className="nring-add" aria-hidden="true">+</span>
        </span>
      </button>
    );
  }
  if (loading) {
    return (
      <button type="button" className="notch-hit" aria-label="CC Logins: loading usage." onClick={onExpand}>
        <span role="status" className="sr-only">Loading</span>
        {[0, 1, 2].map((slot) => (
          <span className="nrow" key={slot}>
            <span className="mark" />
            <UsageRing pct={null} loading size={28} label="Loading usage" />
          </span>
        ))}
      </button>
    );
  }
  if (failed) {
    return (
      <button type="button" className="notch-hit" aria-label="CC Logins: can't load accounts." onClick={onExpand}>
        <span className="nrow">
          <span className="mark" />
          <UsageRing pct={null} stale size={28} label="Accounts could not be loaded" />
        </span>
      </button>
    );
  }

  const recovery = phase?.kind === "recoveryRequired";
  // At most five rows: the recovery alert is one of them, and so is "+N".
  const { visible, overflow } = ringSlots(accounts, activeNumber, recovery ? NOTCH_ROWS - 1 : NOTCH_ROWS);
  const hot = accounts.filter((account) => account.number !== activeNumber && (accountUtilisation(account) ?? 0) >= 75);
  const active = accounts.find((account) => account.number === activeNumber);
  const label =
    `CC Logins: ${accounts.length} account${accounts.length === 1 ? "" : "s"}.` +
    (recovery ? " Recovery required." : "") +
    (active ? ` ${describeAccount(active, true)}.` : "") +
    (hot.length ? ` Near or at limit: ${hot.map(displayName).join(", ")}.` : "") +
    (secondsLeft !== null ? ` Switching in ${secondsLeft} seconds.` : "") +
    " Press Enter for details.";

  return (
    <button type="button" className="notch-hit" aria-label={label} onClick={onExpand}>
      {recovery && (
        <span className="nrow" title="Recovery required">
          <span className="mark" />
          <span className="nring-alert" aria-hidden="true">!</span>
        </span>
      )}
      {visible.map((account) => {
        const isActive = account.number === activeNumber;
        return (
          <span
            className={`nrow${isActive ? " is-active" : ""}${isHeldOut(account) ? " is-off" : ""}`}
            key={account.number}
            title={describeAccount(account, isActive)}
          >
            <span className={`mark${isActive ? " on" : ""}`} />
            <span className="ringwrap">
              <AccountRing account={account} active={isActive} size={28} />
              {isActive && secondsLeft !== null && <span className="nsecs">{secondsLeft}s</span>}
            </span>
          </span>
        );
      })}
      {overflow > 0 && (
        <span className="nrow nrow-more" title={`${overflow} more account${overflow === 1 ? "" : "s"}`}>
          <span className="mark" />
          <span className="nmore">+{overflow}</span>
        </span>
      )}
    </button>
  );
}

interface PeekProps {
  accounts: Account[];
  activeNumber: number | null;
  phase: DaemonPhase | undefined;
  secondsLeft: number | null;
  now: number;
  loading: boolean;
  empty: boolean;
  failedMessage: string | null;
  switchError: string | null;
  switchPending: boolean;
  onExpand: () => void;
  onOpenAdd: () => void;
  onRetry: () => void;
  onSwitchNow: () => void;
  onHold: () => void;
}

function PeekBanner({ phase, secondsLeft, target }: { phase: DaemonPhase; secondsLeft: number | null; target: string }) {
  switch (phase.kind) {
    case "warning":
      return (
        <div className="banner caution" role="status">
          <span title={target}>Switch planned to {target}</span>
          <span className="sp" />
          <span className="num">{secondsLeft === 0 ? "switching now" : `switching in ${secondsLeft ?? 0}s`}</span>
        </div>
      );
    case "switching":
      return <div className="banner caution">Switching accounts now…</div>;
    case "exhausted":
      return <div className="banner danger">All accounts at their limit</div>;
    case "degraded":
      return (
        <div className="banner caution">
          {phase.reason === "usageUnknown" ? "Usage is currently unknown" : "The latest usage fetch failed"}
        </div>
      );
    case "recoveryRequired":
      return (
        <div className="banner danger" style={{ display: "block" }}>
          <b>Recovery required</b>
          <div style={{ marginTop: 4 }}>{phase.detail}</div>
        </div>
      );
    default:
      return null;
  }
}

function footLabel(phase: DaemonPhase | undefined): string {
  if (phase?.kind === "disabled") return "Auto-switch off";
  if (phase?.kind === "paused") return "Auto-switch held";
  return "Auto-switch on";
}

function PeekView({
  accounts,
  activeNumber,
  phase,
  secondsLeft,
  now,
  loading,
  empty,
  failedMessage,
  switchError,
  switchPending,
  onExpand,
  onOpenAdd,
  onRetry,
  onSwitchNow,
  onHold,
}: PeekProps) {
  if (empty) {
    return (
      <div className="notch-empty">
        <div>No accounts yet — open the app to add one.</div>
        <button type="button" className="btn" onClick={onOpenAdd}>
          Open app
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <div className="notch-empty" onClick={onExpand}>
        <span className="loading" role="status">Loading</span>
        <span className="notch-muted">Reading usage…</span>
      </div>
    );
  }
  if (failedMessage !== null) {
    return (
      <div className="notch-empty">
        <div>{failedMessage}</div>
        <button type="button" className="btn" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }

  const warningTarget = phase?.kind === "warning" ? accounts.find((account) => account.number === phase.to) : undefined;
  const targetName = warningTarget ? displayName(warningTarget) : phase?.kind === "warning" ? `account ${phase.to}` : "";

  return (
    <div className="notch-peek" onClick={onExpand}>
      {phase && <PeekBanner phase={phase} secondsLeft={secondsLeft} target={targetName} />}
      {phase?.kind === "warning" && warningTarget && (
        <div className="notch-actions" onClick={(event) => event.stopPropagation()}>
          <button
            type="button"
            className="btn"
            disabled={switchPending || needsRelogin(warningTarget)}
            onClick={onSwitchNow}
          >
            Switch now
          </button>
          <button type="button" className="btn ghost" onClick={onHold}>
            Hold 1h
          </button>
        </div>
      )}
      {switchError && <div className="notch-error" role="alert">{switchError}</div>}
      <div className="notch-plist" role="list">
        {accounts.map((account) => {
          const isActive = account.number === activeNumber;
          const dim = isHeldOut(account) || needsRelogin(account);
          const api = isApiAccount(account);
          const gate = api ? null : binding(account);
          const reset = !dim && gate ? resetText(gate.window, now) : null;
          const isNext = phase?.kind === "warning" && phase.to === account.number;
          return (
            <div
              className={`nprow${isActive ? " is-active" : ""}${dim ? " dim" : ""}`}
              role="listitem"
              aria-label={describeAccount(account, isActive)}
              key={account.number}
            >
              <span className={`mark${isActive ? " on" : ""}`} />
              <AccountRing account={account} active={isActive} size={26} />
              <span className="alias" title={displayName(account)}>{displayName(account)}</span>
              <PlanBadge usage={account.usage} apiKey={api} />
              {isHeldOut(account) && <span className="pill">held out</span>}
              {needsRelogin(account) && <span className="pill danger" title="Re-login required">Re-login</span>}
              {isStale(account) && (
                <span className="pill caution" title={`Last reading ${staleAge(account) || "a while"} ago`}>
                  stale{staleAge(account) ? ` ${staleAge(account)}` : ""}
                </span>
              )}
              {isNext && <span className="pill">next</span>}
              <span className="rst">
                {!dim && api && apiSpendShort(account.billing)}
                {!dim && !api && !gate && <span className="w">no reading</span>}
                {reset && (
                  <>
                    <span className="w">{gate?.label}</span> {reset}
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>
      <div className="notch-pfoot">
        <span>{footLabel(phase)}</span>
      </div>
    </div>
  );
}

// ── the panel ────────────────────────────────────────────────────────────────

export default function NotchPanel() {
  const settings = useSettings();
  const { scenario, sampleShape } = useMemo(() => {
    const found = scenarioFromSearch(window.location.search);
    if (found) applyScenarioData(found);
    return { scenario: found, sampleShape: sampleShapeFromSearch(window.location.search) };
  }, []);

  // Scenario 10 shows the light theme without touching the real setting.
  const themed = useMemo<UseSettingsResult>(
    () =>
      scenario?.theme && settings.settings
        ? { ...settings, settings: { ...settings.settings, theme: scenario.theme } }
        : settings,
    [scenario, settings],
  );
  useTheme(themed);

  const snap = useSnapshot();
  const daemon = useDaemonStatus();

  const [mode, setModeState] = useState<NotchMode>(scenario?.mode ?? "collapsed");
  const [status, setStatus] = useState<NotchStatus | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switchPending, setSwitchPending] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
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

  const phase: DaemonPhase | undefined = scenario?.phase ?? daemon.status?.phase;
  const accounts = useMemo(
    () => snap.snapshot?.environments.flatMap((environment) => environment.accounts) ?? [],
    [snap.snapshot],
  );
  const activeNumber =
    accounts.find((account) => account.active)?.number ?? snap.snapshot?.activeAccountNumber ?? null;
  const notConfigured = snap.error instanceof IpcError && snap.error.isNotConfigured;
  const loading = (scenario?.loading ?? false) || (snap.loading && !snap.snapshot);
  const empty = !loading && (notConfigured || (snap.snapshot !== null && accounts.length === 0));
  const failed = !loading && !empty && snap.snapshot === null;
  const failedMessage = failed ? (snap.error?.message ?? "Can't load accounts.") : null;
  const warning = phase?.kind === "warning" ? phase : null;
  const now = useNotchClock(warning !== null, mode === "peek");
  const secondsLeft = warning ? Math.max(0, Math.ceil((Date.parse(warning.deadline) - now) / 1000)) : null;
  const shape: NotchShape = sampleShape ?? status?.shape ?? "curved";
  const maxHeight = useNotchMaxHeight();
  const rootStyle = useMemo<CSSProperties | undefined>(
    () => (maxHeight === null ? undefined : ({ "--notch-max-h": `${maxHeight}px` } as CSSProperties)),
    [maxHeight],
  );

  // ── mode changes ──

  const releaseMenuHold = useCallback(() => {
    if (!menuHoldRef.current) return;
    menuHoldRef.current = false;
    setMenuOpen(false);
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
    setMenuOpen(true);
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
        // A reply to our own resize is not news; anything else is.
        if (sizeCalls.current === 0 && next.mode !== modeRef.current) setMode(next.mode);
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

  const reportSize = useCallback(
    ({ height }: { width: number; height: number }) => {
      if (holdLayoutRef.current || menuHoldRef.current) {
        pendingHeightRef.current = height;
        return;
      }
      pendingHeightRef.current = null;
      sendSize(mode, height);
    },
    [mode, sendSize],
  );
  const { measure } = useSizeToContent(rootRef, {
    width: WIDTH[mode],
    onSize: reportSize,
    minHeight: NOTCH_MIN_HEIGHT,
  });

  /** The backend has ended the drag and saved the position: let the held layout through. */
  const settleLayout = useCallback(() => {
    holdLayoutRef.current = false;
    flushLayout();
  }, [flushLayout]);

  // A keyboard opens the expanded view: put focus inside it, so Tab starts at the head.
  useEffect(() => {
    if (mode === "expanded") expandedRef.current?.focus({ preventScroll: true });
  }, [mode]);

  // ── actions ──

  const onSwitchNow = useCallback(() => {
    if (!warning) return;
    setSwitchError(null);
    setSwitchPending(true);
    switchAccount(warning.to)
      .then(() => snap.refresh())
      .catch((reason: unknown) => {
        setSwitchError(reason instanceof Error ? reason.message : "Couldn't switch accounts.");
      })
      .finally(() => setSwitchPending(false));
  }, [warning, snap]);

  const onHold = useCallback(() => {
    setSwitchError(null);
    settings.snooze(3600).catch((reason: unknown) => {
      setSwitchError(reason instanceof Error ? reason.message : "Couldn't pause auto-switch.");
    });
  }, [settings]);

  const openMainWindow = useCallback(() => void openMain().catch(() => undefined), []);
  const openAddAccount = useCallback(() => void openMain("home").catch(() => undefined), []);

  const onExpandedKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const container = expandedRef.current;
    const target = event.target as HTMLElement;
    if (!container || (target !== container && !target.closest(".pop-item"))) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".pop-item:not(:disabled)"));
    if (rows.length === 0) return;
    event.preventDefault();
    const index = rows.indexOf(target);
    const next =
      event.key === "ArrowDown"
        ? rows[index < 0 ? 0 : Math.min(rows.length - 1, index + 1)]
        : rows[index < 0 ? rows.length - 1 : Math.max(0, index - 1)];
    next?.focus();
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

  const headProps = {
    menuOpen,
    onOpenMain: openMainWindow,
    onMenu: (anchor?: { x: number; y: number }) => showMenu(anchor?.x, anchor?.y),
    onCollapse: collapse,
  };

  return (
    <>
      {!hasBackend() && mode !== "expanded" && (
        <div className="notch-sample">
          <SampleDataBanner />
        </div>
      )}
      <div
        className={`notch${dragging ? " is-dragging" : ""}`}
        ref={rootRef}
        data-mode={mode}
        data-shape={shape}
        style={rootStyle}
        onPointerEnter={hover}
        onPointerOver={hover}
        onPointerMove={hover}
        onPointerLeave={pointerLeave}
        onContextMenu={onContextMenu}
      >
        <span className="notch-shoulder is-top" aria-hidden="true" />
        <div className="notch-shell">
          {mode === "collapsed" && (
            <CollapsedView
              accounts={accounts}
              activeNumber={activeNumber}
              phase={phase}
              secondsLeft={secondsLeft}
              loading={loading}
              empty={empty}
              failed={failed}
              onExpand={expand}
              onOpenAdd={openAddAccount}
            />
          )}
          {mode === "peek" && (
            <PeekView
              accounts={accounts}
              activeNumber={activeNumber}
              phase={phase}
              secondsLeft={secondsLeft}
              now={now}
              loading={loading}
              empty={empty}
              failedMessage={failedMessage}
              switchError={switchError}
              switchPending={switchPending}
              onExpand={expand}
              onOpenAdd={openAddAccount}
              onRetry={() => void snap.refresh()}
              onSwitchNow={onSwitchNow}
              onHold={onHold}
            />
          )}
          {mode === "expanded" && (
            <div className="notch-exp" ref={expandedRef} tabIndex={-1} onKeyDown={onExpandedKeyDown}>
              <DisplayModeProvider value={settings.settings?.displayMode ?? "used"}>
                <QuotaView
                  settings={settings}
                  snap={snap}
                  daemon={daemon}
                  onCommit={measure}
                  header={<NotchHead variant="bar" {...headProps} />}
                  headActions={<NotchHead variant="inline" {...headProps} />}
                  renderRing={(account, active, size) => (
                    <AccountRing account={account} active={active} size={size} />
                  )}
                />
              </DisplayModeProvider>
            </div>
          )}
          <NotchGrip offset={status?.offset ?? null} onDraggingChange={grabbed} onDragSettled={settleLayout} />
        </div>
        <span className="notch-shoulder is-bottom" aria-hidden="true" />
      </div>
    </>
  );
}
