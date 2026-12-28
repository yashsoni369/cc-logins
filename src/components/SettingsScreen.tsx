import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  accountDialogStatus,
  claudeBinaryStatus,
  getNotchStatus,
  IpcError,
  onAccountDialogStatus,
  onNotchStatus,
  retryAccountDialog,
} from "@/lib/api";
import { leftPct, readingOf } from "@/lib/limits";
import { ensureNotificationPermission, useAutostart } from "@/lib/notifications";
import { type ClockFormat } from "@/lib/time";
import type { Outlook } from "@/lib/useForecast";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { Theme } from "@/lib/useTheme";
import type { UseUpdateResult } from "@/lib/useUpdate";
import { aboutClock, clockAt, OS_NAME, shownPct } from "@/lib/words";
import { displayName, type AccountDialogStatus, type ClaudeBinaryStatus, type NotchStatus, type Settings, type Snapshot } from "@/types";
import AboutSection from "./AboutSection";
import RemoveLinks from "./settings/RemoveLinks";
import { colourClass } from "./Avatar";
import { LoadingPane } from "./Loading";
import Toggle from "./Toggle";
import NotchPlace from "./settings/NotchPlace";
import OtherPlaces from "./settings/OtherPlaces";
import Segmented, { type SegOption } from "./ui/Segmented";

/** `undefined` while still fetching; `null` once known unavailable (no backend). */
type Loadable<T> = T | null | undefined;

/** First Claude Code release that understands the "keep open chats going" setting. */
const ACCOUNT_DIALOG_MIN_VERSION = "2.1.337";

interface Note {
  text: string;
  warn: boolean;
}

/** How "keep open chats going" landed in Claude Code's own settings file. Silent when there is nothing to say. */
function accountDialogNotes(status: AccountDialogStatus | null | undefined, on: boolean): Note[] {
  if (!status) return [];
  const notes: Note[] = [];
  if (status.state === "invalid") notes.push({ text: `Not changed: ${status.path} has a mistake in it, so it was left alone.`, warn: true });
  else if (status.state === "unsupported") notes.push({ text: `Not changed: ${status.path} is written in a way CC Logins doesn't edit.`, warn: true });
  else if (status.state === "error") notes.push({ text: `Couldn't change ${status.path}${status.detail ? `: ${status.detail}` : "."}`, warn: true });
  else if (on && status.state === "applied") notes.push({ text: `Set in ${status.path}`, warn: false });
  else if (on && status.state === "userValue") notes.push({ text: status.userValue === "off" ? "Left as you set it (off)." : "Left as you set it.", warn: false });
  else if (on && status.state === "busy") notes.push({ text: "Another change is going on. Look again in a moment.", warn: false });
  if (!on && status.removalPending) notes.push({ text: "Couldn't take the setting out yet.", warn: true });
  if (on) {
    const { state, tooOld, value } = status.claudeVersion;
    if (state === "known" && tooOld) {
      notes.push({ text: `This needs Claude Code ${ACCOUNT_DIALOG_MIN_VERSION} or newer.${value ? ` You have ${value}.` : ""}`, warn: true });
    } else if (state === "unknown") {
      notes.push({ text: "Couldn't tell which Claude Code version you have.", warn: false });
    }
  }
  return notes;
}

type Grace = "0" | "60" | "300";
type Cooldown = "300" | "900" | "3600";
type Retention = "7" | "14" | "30" | "90";

/** The closest option for a value that was set somewhere else, so it still shows sensibly. */
function nearest<T extends string>(options: Array<SegOption<T>>, value: number): T {
  return options.reduce((best, o) => (Math.abs(Number(o.id) - value) < Math.abs(Number(best.id) - value) ? o : best)).id;
}

const GRACE: Array<SegOption<Grace>> = [
  { id: "0", label: "No warning" },
  { id: "60", label: "1 minute" },
  { id: "300", label: "5 minutes" },
];
const COOLDOWN: Array<SegOption<Cooldown>> = [
  { id: "300", label: "5 min" },
  { id: "900", label: "15 min" },
  { id: "3600", label: "1 hour" },
];
const RETENTION: Array<SegOption<Retention>> = [
  { id: "7", label: "7 days" },
  { id: "14", label: "14 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
];
const COLOURS: Array<SegOption<Theme>> = [
  { id: "day", label: "Light" },
  { id: "night", label: "Dark" },
  { id: "system", label: "Same as my computer" },
];
const SHOW: Array<SegOption<"left" | "used">> = [
  { id: "left", label: "What's left" },
  { id: "used", label: "What's used" },
];
/** Ten past two in the afternoon, to show what each time format looks like. */
const SAMPLE_TIME = new Date(2026, 0, 1, 14, 10).getTime();
const TIME: Array<SegOption<ClockFormat>> = [
  { id: "12h", label: clockAt(SAMPLE_TIME, "12h") },
  { id: "24h", label: clockAt(SAMPLE_TIME, "24h") },
  { id: "system", label: "Same as my computer" },
];

const STRATEGIES: Array<{ id: Settings["strategy"]; title: string; text: string; rule: string; bars: number[]; pick: number }> = [
  { id: "most-headroom", title: "Least used", text: "Best for long work", rule: "your least used account", bars: [65, 12, 45], pick: 1 },
  { id: "next-available", title: "My order", text: "The next one in your list", rule: "the next account in your list", bars: [30, 45, 20], pick: 0 },
  { id: "consume-first", title: "Resets soonest", text: "Uses up what would expire", rule: "the account that resets soonest", bars: [40, 25, 70], pick: 2 },
];

/** The backend keeps the line between these, in percent used. */
const LINE_MIN = 50;
const LINE_MAX = 99;
/** Wait this long, in ms, after a drag before saving. */
const SLIDER_COMMIT_MS = 400;

const SECTIONS = [
  ["switching", "Auto-switch"],
  ["alerts", "Alerts"],
  ["screen", "On your screen"],
  ["computer", "This computer"],
  ["advanced", "Advanced"],
  ["about", "About"],
] as const;

type AlertKey = "notifyOnSwitch" | "notifyOnExhausted" | "notifyOnExpiry";

interface SettingsScreenProps {
  runtime: UseSettingsResult;
  /** Owned by `App`, so the background check and this screen show the same answer. */
  update: UseUpdateResult;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  themeError: string | null;
  snapshot: Snapshot | null;
  outlook: Outlook;
  onAutoSwitch: (on: boolean) => void;
  locked: boolean;
  recoveryBlocked: boolean;
  onWake: (envId: string) => void;
  pendingWake: string | null;
  wakeError: { envId: string; message: string } | null;
}

/** Every choice, in plain sentences. Each saves at once and then shows what was really saved. */
export default function SettingsScreen({
  runtime,
  theme,
  onThemeChange,
  themeError,
  update: updater,
  snapshot,
  outlook,
  ...rest
}: SettingsScreenProps) {
  const { settings, live, loading, update } = runtime;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [alertNote, setAlertNote] = useState<string | null>(null);
  // While dragging, before the save comes back.
  const [draftThreshold, setDraftThreshold] = useState<number | null>(null);
  // `null` means "not editing".
  const [binaryDraft, setBinaryDraft] = useState<string | null>(null);
  const [binaryStatus, setBinaryStatus] = useState<Loadable<ClaudeBinaryStatus>>(undefined);
  const [dialogStatus, setDialogStatus] = useState<Loadable<AccountDialogStatus>>(undefined);

  const accounts = useMemo(() => snapshot?.environments.flatMap((e) => e.accounts) ?? [], [snapshot]);
  const persistStartAtLogin = useCallback((enabled: boolean) => update({ startAtLogin: enabled }), [update]);
  const autostart = useAutostart(persistStartAtLogin);

  // Only a real backend reports it, so sample data never claims the notch failed.
  const [notch, setNotch] = useState<NotchStatus | null>(null);
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    getNotchStatus()
      .then((result) => {
        if (active && result.live) setNotch(result.data);
      })
      .catch(() => {});
    onNotchStatus((next) => {
      if (active) setNotch(next);
    })
      .then((off) => {
        if (active) unlisten = off;
        else off();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  // No reason yet means the notch is still on its way up, which is not a failure.
  const notchNote =
    notch?.reason === "wayland"
      ? "This desktop can't show the widget, so CC Logins is an icon near the clock."
      : notch?.enabled && !notch.active && notch.reason !== null
        ? "The widget couldn't be shown, so CC Logins is an icon near the clock for now."
        : null;

  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const refreshBinaryStatus = useCallback(() => {
    claudeBinaryStatus()
      .then((result) => {
        if (mounted.current) setBinaryStatus(result.data);
      })
      .catch(() => {
        if (mounted.current) setBinaryStatus(null);
      });
  }, []);

  // Counts the statuses that arrived as events, so a read that was already on
  // its way never replaces a newer one that an event brought.
  const dialogEvents = useRef(0);

  const refreshDialogStatus = useCallback(() => {
    const seen = dialogEvents.current;
    accountDialogStatus()
      .then((result) => {
        if (mounted.current && dialogEvents.current === seen) setDialogStatus(result.data);
      })
      .catch(() => {
        if (mounted.current && dialogEvents.current === seen) setDialogStatus(null);
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    refreshBinaryStatus();
    // Subscribe first, then read: a result that lands between the two is
    // neither missed nor overwritten by an older read.
    let active = true;
    let unlisten: (() => void) | undefined;
    onAccountDialogStatus((next) => {
      if (!active) return;
      dialogEvents.current += 1;
      setDialogStatus(next);
    })
      .then((off) => {
        if (active) unlisten = off;
        else off();
      })
      .catch(() => {})
      .then(() => {
        if (active) refreshDialogStatus();
      });
    return () => {
      active = false;
      unlisten?.();
      mounted.current = false;
      if (commitTimer.current != null) clearTimeout(commitTimer.current);
    };
  }, [refreshBinaryStatus, refreshDialogStatus]);

  /** Sends only named fields. Resolves to whether the write went through; a failure lands in the banner. */
  const commit = useCallback(
    async (patch: Partial<Settings>): Promise<boolean> => {
      try {
        await update(patch);
        if (!mounted.current) return true;
        setDraftThreshold(null);
        setSaveError(null);
        return true;
      } catch (err) {
        if (!mounted.current) return false;
        setDraftThreshold(null);
        setSaveError(err instanceof IpcError ? err.message : "Couldn't save that. Try again.");
        return false;
      }
    },
    [update],
  );

  /** Immediate controls (toggle/segmented): no clamping applies to these fields, so the sent value is safe to show right away. */
  const commitField = useCallback(
    <K extends keyof Settings>(key: K, value: Settings[K]) => {
      void commit({ [key]: value } as Pick<Settings, K>);
    },
    [commit],
  );

  /** Turning an alert on is the moment to ask the computer for permission, never at launch. */
  const commitAlert = useCallback(
    (key: AlertKey, value: boolean) => {
      commitField(key, value);
      if (!value) return;
      void ensureNotificationPermission().then((granted) => {
        if (!mounted.current) return;
        setAlertNote(
          granted || !live
            ? null
            : "Your computer is blocking messages from CC Logins. Allow them in its notification settings and these start working.",
        );
      });
    },
    [commitField, live],
  );

  const commitThreshold = useCallback(
    (value: number) => {
      setDraftThreshold(value);
      if (commitTimer.current != null) clearTimeout(commitTimer.current);
      commitTimer.current = setTimeout(() => {
        void commit({ threshold: value });
      }, SLIDER_COMMIT_MS);
    },
    [commit],
  );

  /** Free text, so it is only sent once finished: on leaving the field or Enter. */
  const commitBinaryPath = useCallback(() => {
    setBinaryDraft((draft) => {
      if (draft === null) return null;
      const trimmed = draft.trim();
      const current = settings?.claudeBinaryPath ?? "";
      if (trimmed !== current) {
        void commit({ claudeBinaryPath: trimmed === "" ? null : trimmed }).then((ok) => {
          if (ok) refreshBinaryStatus();
        });
      }
      return null;
    });
  }, [commit, settings, refreshBinaryStatus]);

  /** Ask the backend to try the removal again; its answer is the new status. */
  /** Tries the removal again; the answer is the new status. */
  const retryDialog = useCallback(() => {
    retryAccountDialog()
      .then((next) => {
        dialogEvents.current += 1;
        if (mounted.current) setDialogStatus(next);
      })
      .catch(() => {});
  }, []);

  if (loading || !settings) return <LoadingPane label="Reading your settings" />;

  const threshold = draftThreshold ?? settings.threshold;
  const active = accounts.find((a) => a.active) ?? null;
  const reading = active ? readingOf(active, settings.countFable ?? false) : null;
  // On paid credits the plan itself is empty, and that is what auto-switch goes by.
  const left = reading?.kind === "credits" ? 0 : reading ? leftPct(reading) : null;
  const used = left === null ? null : shownPct(100 - left, "used");
  const name = active ? displayName(active) : "The account in use";
  const strategy = STRATEGIES.find((s) => s.id === settings.strategy) ?? STRATEGIES[0]!;
  // A backend that predates the setting does not send it; that means on.
  const skipAccountDialog = settings.skipAccountDialog ?? true;
  const dialogNotes = accountDialogNotes(dialogStatus, skipAccountDialog);

  const minutes = Math.round(settings.graceSeconds / 60);
  const warning = settings.graceSeconds <= 0 ? "" : `, with a ${Math.max(1, minutes)}-minute warning`;
  const rule = settings.autoSwitchEnabled
    ? `When ${active && used !== null ? name : "an account"} reaches ${threshold}%, switch to ${strategy.rule}${warning}.`
    : "CC Logins only shows your numbers, and you choose when to switch.";

  const pace = (() => {
    if (!active || !outlook.ready) return null;
    if (reading?.kind === "none") return `There is no usage data for ${name} yet.`;
    if (left === null) return `${name} has no limit to run into, so this starts with the next account.`;
    if (100 - left >= threshold) return `${name} is already past that, so you would switch right away.`;
    const { segments } = outlook.forecastWith({ threshold, autoSwitchEnabled: true });
    const first = segments[0];
    if (!first?.sure) return "There isn't enough recent use to say when that would be.";
    // Alone in the forecast, it lasts to the end of it.
    return segments.length > 1
      ? `At today's pace, that is about ${aboutClock(first.to, settings.clockFormat)}.`
      : "At today's pace, you will not reach that in the next 12 hours.";
  })();

  const row = (key: string, title: string, text: string | null, control: ReactNode, first = false) => (
    <div className={`st${first ? " first" : ""}`} key={key}>
      <div>
        <b>{title}</b>
        {text && <p>{text}</p>}
      </div>
      {control}
    </div>
  );
  const alert = (key: AlertKey, title: string, text: string | null, first = false) =>
    row(key, title, text, <Toggle checked={settings[key]} ariaLabel={`Tell me when: ${title}`} onChange={(v) => commitAlert(key, v)} />, first);

  const pickStrategy = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const to = (index + step + STRATEGIES.length) % STRATEGIES.length;
    (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
    commitField("strategy", STRATEGIES[to]!.id);
  };

  const showSection = (id: string) => {
    const section = document.getElementById(`set-${id}`);
    if (id === "advanced") section?.querySelector("details")?.setAttribute("open", "");
    section?.scrollIntoView({ block: "start" });
  };

  return (
    <div className="sets">
      <nav aria-label="Settings sections">
        {SECTIONS.map(([id, label]) => (
          <button key={id} type="button" onClick={() => showSection(id)}>
            {label}
          </button>
        ))}
      </nav>
      <div>
        {!live && <p className="s m" style={{ marginBottom: 14 }}>Sample settings. Outside the app, nothing here is saved.</p>}
        {(saveError || themeError || runtime.error != null) && (
          <p className="note" role="alert" style={{ marginBottom: 16 }}>
            {saveError ?? themeError ?? "Couldn't read your saved settings."}
          </p>
        )}

        <section className="sec" id="set-switching">
          <div className="row" style={{ marginBottom: 12 }}>
            <h2>Auto-switch</h2>
            <span className="sp" />
            <Toggle checked={settings.autoSwitchEnabled} ariaLabel="Auto-switch" disabled={rest.recoveryBlocked} onChange={rest.onAutoSwitch} />
          </div>
          <p className="rule">{rule}</p>
          {settings.autoSwitchEnabled && (
            <>
              {pace && <p className="m">{pace}</p>}
              <div className={`tank ${active ? colourClass(active) : "k5"}`}>
                {used !== null && <div className="f" style={{ width: `${used}%` }} />}
                <div className="z" style={{ width: `${100 - threshold}%` }} />
                {used !== null && (
                  // Beside the filled part when that is too short to hold the words, and clear of the handle.
                  <span className="now" style={used > 30 ? { right: `calc(${100 - Math.min(used, threshold)}% + 16px)`, color: "#fff" } : { left: `calc(${used}% + 14px)` }}>
                    Now, {used}% used
                  </span>
                )}
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={threshold}
                  aria-valuemin={LINE_MIN}
                  aria-valuemax={LINE_MAX}
                  aria-label="Switch when this much is used"
                  aria-valuetext={`${threshold}% used`}
                  onChange={(e) => commitThreshold(Math.min(LINE_MAX, Math.max(LINE_MIN, Number(e.target.value))))}
                />
                <div className="hd" style={{ left: `${threshold}%` }}>
                  <b>Switch at {threshold}%</b>
                </div>
                <div className="tk" aria-hidden="true">
                  {[0, 50, 60, 70, 80, 90, 100].map((p) => (
                    <span key={p} style={{ left: `${p}%` }}>{p}%</span>
                  ))}
                </div>
              </div>

              <h3 id="where-to">Switch to which account?</h3>
              <div className="picks" role="radiogroup" aria-labelledby="where-to">
                {STRATEGIES.map((s, i) => (
                  <button
                    key={s.id}
                    type="button"
                    className="pk"
                    role="radio"
                    aria-checked={s === strategy}
                    tabIndex={s === strategy ? 0 : -1}
                    onClick={() => commitField("strategy", s.id)}
                    onKeyDown={(e) => pickStrategy(e, i)}
                  >
                    <span className="dg" aria-hidden="true">
                      {s.bars.map((h, n) => (
                        <u key={h} className={n === s.pick ? "y" : undefined}>
                          <i style={{ height: `${h}%` }} />
                        </u>
                      ))}
                    </span>
                    <span>
                      <b>{s.title}</b>
                      <span className="s m">{s.text}</span>
                    </span>
                  </button>
                ))}
              </div>

              <div style={{ marginTop: 18 }}>
                {row(
                  "grace",
                  "Warn me first",
                  null,
                  <Segmented ariaLabel="Warn me first" value={nearest(GRACE, settings.graceSeconds)} options={GRACE} onChange={(v) => commitField("graceSeconds", Number(v))} />,
                  true,
                )}
                {row(
                  "cooldown",
                  "Then stay on it for at least",
                  "Stops it hopping back and forth.",
                  <Segmented ariaLabel="Then stay on it for at least" value={nearest(COOLDOWN, settings.cooldownSeconds)} options={COOLDOWN} onChange={(v) => commitField("cooldownSeconds", Number(v))} />,
                )}
              </div>
            </>
          )}
          {row(
            "fable",
            "I mostly use Fable",
            "Fable has its own weekly limit on some plans. Turn this on and an account also counts as low when its Fable part is low.",
            <Toggle checked={settings.countFable ?? false} ariaLabel="I mostly use Fable" onChange={(v) => commitField("countFable", v)} />,
          )}
        </section>

        <section className="sec" id="set-alerts">
          <h2>Tell me when</h2>
          {alertNote && (
            <p className="note" role="status" style={{ marginBottom: 8 }}>
              {alertNote}
            </p>
          )}
          {alert("notifyOnExpiry", "A sign-in is about to end", "A week before, on the last day, and if one ends early.")}
          {alert("notifyOnSwitch", "Auto-switch changed the account", "Not when you switch yourself.")}
          {alert("notifyOnExhausted", "Everything is empty", "With the time the first one resets.")}
        </section>

        <section className="sec" id="set-screen">
          <h2>On your screen</h2>
          <div className="st">
            <div>
              <b>Widget on the screen edge</b>
              <p>Drag the tab on the little screen to place it. When it is off, CC Logins is an icon near the clock.</p>
              {notchNote && <p role="status">{notchNote}</p>}
            </div>
            <NotchPlace offset={settings.notchOffset} on={settings.notchEnabled} onChange={(v) => commitField("notchOffset", v)} />
            <Toggle checked={settings.notchEnabled} ariaLabel="Widget on the screen edge" onChange={(v) => commitField("notchEnabled", v)} />
          </div>
          {row("show", "Show me", null, <Segmented ariaLabel="Show me" value={settings.displayMode ?? "used"} options={SHOW} onChange={(v) => commitField("displayMode", v)} />)}
          {row("colours", "Colours", null, <Segmented ariaLabel="Colours" value={theme} options={COLOURS} onChange={onThemeChange} />)}
          {row("time", "Time", null, <Segmented ariaLabel="Time" value={settings.clockFormat} options={TIME} onChange={(v) => commitField("clockFormat", v)} />)}
        </section>

        <section className="sec" id="set-computer">
          <h2>This computer</h2>
          <div className="st">
            <div>
              <b>Open when I sign in to {OS_NAME}</b>
              {autostart.error && (
                <p className="err" role="alert">
                  {autostart.error}
                </p>
              )}
            </div>
            <Toggle
              checked={autostart.enabled ?? settings.startAtLogin}
              ariaLabel={`Open when I sign in to ${OS_NAME}`}
              pending={autostart.pending}
              disabled={!live}
              onChange={(v) => void autostart.set(v)}
            />
          </div>
          <div className="st">
            <div>
              <b>Keep open chats going after a switch</b>
              <p>Without this, Claude Code stops them to ask. That chat's history is then shared with the account you move to.</p>
              {dialogNotes.map((note) => (
                <p key={note.text} role="status" className={note.warn ? "err" : "s"}>
                  {note.text}
                </p>
              ))}
              {!skipAccountDialog && dialogStatus?.removalPending && (
                <button type="button" className="btn" style={{ marginTop: 8 }} onClick={retryDialog}>
                  Try again
                </button>
              )}
            </div>
            <Toggle checked={skipAccountDialog} ariaLabel="Keep open chats going after a switch" onChange={(v) => commitField("skipAccountDialog", v)} />
          </div>
          {row(
            "updates",
            "Look for updates",
            "Asks GitHub once a day and sends only your version number. Nothing is installed until you say so.",
            <Toggle checked={settings.autoCheckUpdates} ariaLabel="Look for updates" onChange={(v) => commitField("autoCheckUpdates", v)} />,
          )}
        </section>

        <section className="sec" id="set-advanced">
          <details>
            <summary>Advanced</summary>
            {row(
              "retention",
              "Keep detailed history for",
              "Older days are kept as one line per day, so the long view stays.",
              <Segmented ariaLabel="Keep detailed history for" value={nearest(RETENTION, settings.historyRetentionDays)} options={RETENTION} onChange={(v) => commitField("historyRetentionDays", Number(v))} />,
            )}
            <OtherPlaces environments={snapshot?.environments ?? []} onWake={rest.onWake} pending={rest.pendingWake} error={rest.wakeError} locked={rest.locked} />
            <div className="st">
              <div>
                <label htmlFor="claude-path">
                  <b>Where Claude Code is</b>
                </label>
                <p>Found by itself. Change it only if that is wrong.</p>
                {binaryStatus?.found && <p style={{ overflowWrap: "anywhere" }}>Using {binaryStatus.path}</p>}
                {binaryStatus && !binaryStatus.found && <p className="err">{binaryStatus.message ?? "Not found."}</p>}
              </div>
              <input
                id="claude-path"
                type="text"
                style={{ width: 260 }}
                spellCheck={false}
                autoComplete="off"
                placeholder="Found automatically"
                value={binaryDraft ?? settings.claudeBinaryPath ?? ""}
                onChange={(e) => setBinaryDraft(e.target.value)}
                onBlur={commitBinaryPath}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") setBinaryDraft(null);
                }}
              />
            </div>
            <RemoveLinks />
            {row("checks", "How often it checks", "About every 5 minutes, sooner when an account is nearly empty. Claude only allows about 30 checks an hour for each account.", null)}
            {row(
              "store",
              "Where your sign-ins are kept",
              "In CC Logins' own folder, apart from every other tool. Switching puts the one you pick where Claude Code looks for it. The exact folders are under About.",
              null,
            )}
          </details>
        </section>

        <AboutSection update={updater} />
      </div>
    </div>
  );
}
