/**
 * The panel, shared by the open notch and the tray: what to know now, one plain
 * list with the account in use first, and "Auto-switch".
 *
 * - `QuotaDetails` (the tray) reads the snapshot and the switching status itself.
 * - `QuotaView` (the notch) is the same panel fed by its caller, which already
 *   holds both. Opening it must not ask for the numbers again.
 */

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import AccountRow from "@/components/notch/AccountRow";
import { noticeFor } from "@/components/notch/notice";
import PanelMenu, { type MenuItem } from "@/components/notch/PanelMenu";
import { useNotchActions, type NotchActions } from "@/components/notch/useNotchActions";
import { secondsUntil, useNotchData, type NotchData } from "@/components/notch/useNotchData";
import WaterLoader from "@/components/WaterLoader";
import { openMain, quitApp } from "@/lib/api";
import { useNow } from "@/lib/time";
import { useDaemonStatus } from "@/lib/useDaemonStatus";
import type { UseSettingsResult } from "@/lib/useSettings";
import { useSnapshot } from "@/lib/useSnapshot";
import { displayName, maskEmail, type DaemonPhase, type MainView } from "@/types";

export function SampleDataBanner() {
  return (
    <div className="nsample" role="status">
      Sample data. These are not your real accounts.
    </div>
  );
}

/** Ticks each second while a switch counts down. */
export function useSecondsLeft(phase: DaemonPhase | undefined): number | null {
  const [now, setNow] = useState(Date.now);
  const counting = phase?.kind === "warning";
  useLayoutEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting, phase]);
  return secondsUntil(phase, now);
}

/** How much of the warning is left, as a line that runs out. */
function Drain({ secondsLeft, total }: { secondsLeft: number; total: number }) {
  return (
    <div className="ndrain" aria-hidden="true">
      <i style={{ width: `${Math.min(100, (secondsLeft / Math.max(1, total, secondsLeft)) * 100)}%` }} />
    </div>
  );
}

export interface QuotaDetailsProps {
  /** The result of the caller's `useSettings()`. */
  settings: UseSettingsResult;
  /** Called after every commit, so the window follows the content at once. */
  onCommit?: () => void;
  onClose: () => void;
  /** Browser only: a sample moment's phase and loading state. */
  sample?: { phase: DaemonPhase; loading: boolean } | null;
}

/** The tray panel: reads the snapshot and the switching status itself. */
export default function QuotaDetails({ settings, sample, ...rest }: QuotaDetailsProps) {
  const daemon = useDaemonStatus();
  const snap = useSnapshot();
  const data = useNotchData(snap, settings, sample?.phase ?? daemon.status?.phase, sample?.loading);
  const actions = useNotchActions(settings, snap);
  const secondsLeft = useSecondsLeft(data.phase);
  return (
    <QuotaView
      {...rest}
      surface="tray"
      data={data}
      actions={actions}
      secondsLeft={secondsLeft}
      settingsReady={settings.settings !== null}
      onRetry={() => void snap.refresh()}
    />
  );
}

export interface QuotaViewProps extends Omit<QuotaDetailsProps, "settings" | "sample"> {
  surface: "notch" | "tray";
  data: NotchData;
  actions: NotchActions;
  secondsLeft: number | null;
  settingsReady: boolean;
  onRetry: () => void;
}

export function QuotaView({
  surface,
  data,
  actions,
  secondsLeft,
  settingsReady,
  onCommit,
  onClose,
  onRetry,
}: QuotaViewProps) {
  const now = useNow();
  const [menuOpen, setMenuOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const { active, phase, accounts, next } = data;

  // Every commit, before paint and while hidden: the window follows the content.
  useLayoutEffect(() => {
    onCommit?.();
  });

  const show = (view?: MainView) => {
    void openMain(view).catch(() => undefined);
    onClose();
  };
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>(".ngo") ?? []);
    const at = rows.findIndex((row) => row.closest(".nacc")?.contains(event.target as Node));
    if (at < 0) return;
    event.preventDefault();
    event.stopPropagation();
    rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };

  const ready = data.state === "ready";
  const blocked = phase?.kind === "recoveryRequired";
  const notice = ready ? noticeFor(data, now) : null;
  const target = ready && phase?.kind === "warning" ? phase.to : null;
  const rows = [...accounts].sort((a, b) => Number(b.active) - Number(a.active));

  const plain = {
    loading: { title: "Reading your accounts", text: "This takes a few seconds.", label: null, act: onRetry },
    empty: { title: "No accounts yet", text: "Add your first account in the app.", label: "Add an account", act: () => show("home") },
    failed: { title: "Can't load your accounts", text: "They are safe. Try again in a moment.", label: "Try again", act: onRetry },
  };
  const title = !ready
    ? plain[data.state as keyof typeof plain].title
    : target !== null
      ? `Moving to ${next ? displayName(next) : `account ${target}`} ${secondsLeft ? `in ${secondsLeft}s` : "now"}`
      : (actions.note ?? notice?.title ?? (active ? "Your accounts" : data.unlisted ? "Not in your list yet" : "No account is in use"));

  const checkLabel = actions.checking ? "Checking" : actions.wait > 0 ? `Check again in ${actions.wait}s` : "Check the numbers now";
  const items: MenuItem[] = [{ label: "Open CC Logins", act: () => show() }];
  if (ready) items.push({ label: checkLabel, act: actions.check, disabled: actions.checking || actions.wait > 0 });
  items.push({ label: "Settings", act: () => show("settings") });
  if (ready && data.auto && !blocked) {
    items.push(
      phase?.kind === "paused"
        ? { label: "Resume auto-switch", act: actions.resume }
        : { label: "Stay here for 1 hour", act: actions.stay },
    );
  }
  if (surface === "notch") items.push({ label: "Hide the widget", act: actions.hideNotch });
  items.push({ label: "Quit CC Logins", act: () => void quitApp().catch(() => undefined) });

  const runNotice = (does: "open" | "check" | "resume") =>
    does === "check" ? actions.check() : does === "resume" ? actions.resume() : show("home");

  return (
    <div className={`npanel${menuOpen ? " menu-open" : ""}`}>
      <div className="nrow nbar">
        <b className="cut grow" title={title}>{title}</b>
        {ready && accounts.length > 0 && <span className="sub">% {data.mode}</span>}
      </div>

      {surface === "tray" && ready && !data.live && <SampleDataBanner />}

      {target !== null && secondsLeft !== null && (
        <>
          <Drain secondsLeft={secondsLeft} total={data.graceSeconds} />
          <div className="nrow">
            <button
              type="button"
              className="nbtn p"
              disabled={actions.pending !== null}
              onClick={() => actions.switchTo(target)}
            >
              {actions.pending !== null ? "Switching" : "Switch now"}
            </button>
            <button type="button" className="nbtn" onClick={actions.stay}>
              Stay for 1 hour
            </button>
          </div>
        </>
      )}

      {target === null && notice?.text && (
        <div className={`nnote${notice.tone ? ` ${notice.tone}` : ""}`}>
          <div className="grow">
            <p>{notice.text}</p>
            {notice.detail && <p className="sub ndetail">{notice.detail}</p>}
          </div>
          {notice.action && (
            <button
              type="button"
              className="nbtn"
              disabled={notice.action.does === "check" && (actions.checking || actions.wait > 0)}
              onClick={() => notice.action && runNotice(notice.action.does)}
            >
              {notice.action.label}
            </button>
          )}
        </div>
      )}
      {ready && !active && data.unlisted && (
        <div className="nnote">
          <p className="grow">Claude Code uses {maskEmail(data.unlisted)}. Add it to see its numbers.</p>
          <button type="button" className="nbtn" onClick={() => show("home")}>
            Add it
          </button>
        </div>
      )}
      {actions.error && <p className="nerr" role="alert">{actions.error}</p>}
      <span className="sr-only" role="status">{actions.note}</span>

      {ready ? (
        <>
          {rows.length > 0 && (
            <div className="nlist" role="list" aria-label="Your accounts" ref={listRef} onKeyDown={onListKey}>
              {rows.map((account) => (
                <AccountRow key={account.number} account={account} data={data} actions={actions} now={now} blocked={blocked} onOpenMain={() => show("home")} />
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="nplain" role={data.state === "loading" ? "status" : undefined}>
          {data.state === "loading" && <WaterLoader />}
          <p className="sub">{plain[data.state as keyof typeof plain].text}</p>
          {plain[data.state as keyof typeof plain].label && (
            <button type="button" className="nbtn p" onClick={plain[data.state as keyof typeof plain].act}>
              {plain[data.state as keyof typeof plain].label}
            </button>
          )}
        </div>
      )}

      <div className="nrow nfoot">
        {ready && (
          <>
            <b aria-hidden="true">Auto-switch</b>
            <button
              type="button"
              className="nsw"
              role="switch"
              aria-checked={data.auto}
              aria-label="Auto-switch"
              disabled={blocked || !settingsReady}
              onClick={() => actions.setAuto(!data.auto)}
            />
          </>
        )}
        <span className="grow" />
        <PanelMenu items={items} onOpenChange={setMenuOpen} />
      </div>
    </div>
  );
}
