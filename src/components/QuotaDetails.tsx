/**
 * The full panel, shared by the open notch and the tray: what to know now, the
 * account in use, the others with their switch buttons, and "Auto-switch".
 *
 * - `QuotaDetails` (the tray) reads the snapshot and the switching status itself.
 * - `QuotaView` (the notch) is the same panel fed by its caller, which already
 *   holds both. Opening it must not ask for the numbers again.
 */

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import AccountRow from "@/components/notch/AccountRow";
import Hero from "@/components/notch/Hero";
import Icon from "@/components/notch/Icon";
import { noticeFor } from "@/components/notch/notice";
import PanelMenu, { type MenuItem } from "@/components/notch/PanelMenu";
import { Drain } from "@/components/notch/QuickLook";
import { useNotchActions, type NotchActions } from "@/components/notch/useNotchActions";
import { secondsUntil, useNotchData, type NotchData } from "@/components/notch/useNotchData";
import WeekPace from "@/components/notch/WeekPace";
import WaterLoader from "@/components/WaterLoader";
import { openMain, quitApp } from "@/lib/api";
import { isMismatched, isSignedOut } from "@/lib/notchFace";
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

/** Room for one open row, in px. */
const ROW_OPEN_HEIGHT = 218;

export interface QuotaDetailsProps {
  /** The result of the caller's `useSettings()`. */
  settings: UseSettingsResult;
  /** Called after every commit, so the window follows the content at once. */
  onCommit?: () => void;
  onClose: () => void;
  /** Grow the window by `extra` px first, then run `then`, so nothing is cut off meanwhile. */
  makeRoom?: (extra: number, then: () => void) => void;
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
  makeRoom = (_extra, then) => then(),
}: QuotaViewProps) {
  const now = useNow();
  const [wantedRow, setOpenRow] = useState<number | null>(null);
  const [listHeight, setListHeight] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { active, face, phase, accounts, next } = data;
  // An open row that just became the account in use has left the list.
  const openRow = accounts.some((a) => a.number === wantedRow && !a.active) ? wantedRow : null;

  // Every commit, before paint and while hidden: the window follows the content.
  useLayoutEffect(() => {
    onCommit?.();
  });
  useLayoutEffect(() => {
    if (openRow !== null) document.getElementById(`nrow-${openRow}`)?.parentElement?.scrollIntoView({ block: "nearest" });
  }, [openRow]);

  const show = (view?: MainView) => {
    void openMain(view).catch(() => undefined);
    onClose();
  };
  const toggleRow = (number: number) => {
    if (openRow !== null) {
      setOpenRow(openRow === number ? null : number);
      if (openRow === number) setListHeight(null);
      return;
    }
    // Past this height the list scrolls instead of growing, so the window mostly keeps its size.
    const now = listRef.current?.offsetHeight ?? 0;
    const height = Math.max(ROW_OPEN_HEIGHT, now);
    makeRoom(height - now, () => {
      setListHeight(height);
      setOpenRow(number);
    });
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
  const others = accounts.filter((account) => account.number !== active?.number);

  const plain = {
    loading: { title: "Reading your accounts", text: "This takes a few seconds.", label: null, act: onRetry },
    empty: { title: "No accounts yet", text: "Add your first account in the app.", label: "Add an account", act: () => show("home") },
    failed: { title: "Can't load your accounts", text: "They are safe. Try again in a moment.", label: "Try again", act: onRetry },
  };
  const title = !ready
    ? plain[data.state as keyof typeof plain].title
    : target !== null
      ? `Moving to ${next ? displayName(next) : `account ${target}`} ${secondsLeft ? `in ${secondsLeft}s` : "now"}`
      : (actions.note ?? notice?.title ?? (active ? (data.mode === "left" ? "What's left" : "What's used") : data.unlisted ? "Not in your list yet" : "No account is in use"));

  const items: MenuItem[] = [{ label: "Settings", act: () => show("settings") }];
  if (ready && data.auto && !blocked) {
    items.push(
      phase?.kind === "paused"
        ? { label: "Resume auto-switch", act: actions.resume }
        : { label: "Stay here for 1 hour", act: actions.stay },
    );
  }
  if (surface === "notch") items.push({ label: "Hide the widget, use the icon near the clock", act: actions.hideNotch });
  items.push({ label: "Quit CC Logins", act: () => void quitApp().catch(() => undefined) });

  const checkLabel = actions.checking ? "Checking" : actions.wait > 0 ? `Check again in ${actions.wait}s` : "Check the numbers now";
  const runNotice = (does: "open" | "check" | "resume") =>
    does === "check" ? actions.check() : does === "resume" ? actions.resume() : show("home");

  return (
    <div className="npanel">
      <div className="nrow nbar">
        <b className="cut grow" title={title}>{title}</b>
        <button
          type="button"
          className="nib"
          aria-label={actions.checking ? "Checking" : "Check the numbers now"}
          title={checkLabel}
          disabled={!ready || actions.checking || actions.wait > 0}
          onClick={actions.check}
        >
          <Icon name="refresh" spin={actions.checking} />
        </button>
        <button type="button" className="nib" aria-label="Open CC Logins" title="Open CC Logins" onClick={() => show()}>
          <Icon name="open" />
        </button>
        <button type="button" className="nib" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" />
        </button>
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
          {active && face && <Hero account={active} face={face} data={data} now={now} />}
          {active && face && !isSignedOut(active) && !isMismatched(active) && (
            <WeekPace account={active} face={face} mode={data.mode} now={now} />
          )}
          {others.length > 0 && (
            <div
              className="nlist"
              role="list"
              aria-label="Your other accounts"
              ref={listRef}
              style={listHeight === null || openRow === null ? undefined : { height: listHeight, maxHeight: listHeight }}
              onKeyDown={onListKey}
            >
              {others.map((account) => (
                <AccountRow
                  key={account.number}
                  account={account}
                  data={data}
                  actions={actions}
                  now={now}
                  open={openRow === account.number}
                  blocked={blocked}
                  onToggle={() => toggleRow(account.number)}
                  onOpenMain={() => show("home")}
                />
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
        <PanelMenu items={items} />
      </div>
    </div>
  );
}
