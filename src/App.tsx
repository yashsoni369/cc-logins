import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AddAccountDialog, { type AddStep } from "./components/AddAccountDialog";
import FirstRunScreen from "./components/FirstRunScreen";
import Icon, { type IconName } from "./components/Icon";
import { LoadingPane } from "./components/Loading";
import type { PaletteCommand } from "./components/CommandPalette";
import SettingsScreen from "./components/SettingsScreen";
import Toggle from "./components/Toggle";
import Tooltip from "./components/Tooltip";
import FoldersScreen from "./components/folders/FoldersScreen";
import AccountSheet from "./components/home/AccountSheet";
import HomeScreen, { type RowError } from "./components/home/HomeScreen";
import { ToastProvider, useToast } from "./components/ui/ToastRegion";
import UsageScreen from "./components/usage/UsageScreen";
import {
  addCurrentAccount,
  cancelLogin,
  addToken,
  DEFAULT_SETTINGS,
  hasBackend,
  interactiveLogin,
  IpcError,
  onNavigate,
  quitApp,
  refreshSnapshot,
  reloginAccount,
  removeAccount,
  reorderAccounts,
  setAccountAlias,
  setAccountColour,
  linkFolder,
  setAccountEnabled,
  switchAccount,
  wakeEnvironment,
} from "./lib/api";
import { ClockFormatProvider } from "./lib/clockFormat";
import { moveInOrder } from "./lib/coverage";
import { DisplayModeProvider } from "./lib/displayMode";
import { amountText } from "./lib/headline";
import { canSwitchTo, isOutdated } from "./lib/limits";
import { useQuotaNotifications, useSignInNotices } from "./lib/notifications";
import { useNow } from "./lib/time";
import { useCurrentLogin } from "./lib/useCurrentLogin";
import { useDaemonStatus } from "./lib/useDaemonStatus";
import { useForecast } from "./lib/useForecast";
import { useSettings } from "./lib/useSettings";
import { useSnapshot } from "./lib/useSnapshot";
import { useTheme } from "./lib/useTheme";
import { useUpdate } from "./lib/useUpdate";
import { withTransition } from "./lib/viewTransition";
import { clockAt, MOD_KEY } from "./lib/words";
import { displayName, maskEmail, type DaemonPhase, type Snapshot } from "./types";

// Loaded the first time the palette opens, so `cmdk` stays out of the startup bundle.
const CommandPalette = lazy(() => import("./components/CommandPalette"));

type Screen = "home" | "folders" | "history" | "settings";

const NAV_ITEMS: Array<{ id: Screen; label: string; icon: IconName }> = [
  { id: "home", label: "Home", icon: "home" },
  { id: "folders", label: "Folders", icon: "folder" },
  { id: "history", label: "Usage", icon: "chart" },
  { id: "settings", label: "Settings", icon: "sliders" },
];

/** Screens with nothing to say before the first account. */
const NEEDS_ACCOUNT: Screen[] = ["folders", "history"];

/** Shared across every mutation below: the backend's single credential lock is held elsewhere. */
const BUSY_MESSAGE =
  "Another app is using your accounts right now. Try again in a moment.";

/** What auto-switch is doing now, in a few words. */
export function daemonPhaseLabel(phase: DaemonPhase | undefined, strategy: string | undefined): string {
  switch (phase?.kind) {
    case "disabled":
      return "Off. You choose when to switch.";
    case "paused":
      return "Paused for now";
    case "cooldown":
      return "Just switched, so it stays put for a while";
    case "warning":
      return "About to switch";
    case "switching":
      return "Switching now";
    case "exhausted":
      return "Every account is empty";
    case "degraded":
      return "Waiting for new numbers";
    case "recoveryRequired":
      return "Needs a restart";
    case "monitoring":
      return `On. ${strategy === "next-available" ? "Picks the next one in your list" : strategy === "consume-first" ? "Picks the one that resets soonest" : "Picks your least used account"}.`;
    default:
      return "Starting up";
  }
}

/** Relaunches the app, which finishes a switch that stopped halfway. */
async function restartApp(): Promise<void> {
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

/** The stuck switch, on the screens that have no headline of their own. */
export function MainRecoveryBanner({ phase }: { phase: Extract<DaemonPhase, { kind: "recoveryRequired" }> }) {
  return (
    <div className="note row" role="alert" style={{ marginBottom: 16 }}>
      <div style={{ flex: 1 }}>
        <b>A switch stopped halfway.</b> Your accounts are safe. Restart CC Logins and it will finish the job.
        <div className="s">{phase.detail}</div>
      </div>
      {hasBackend() && (
        <button type="button" className="btn p" onClick={() => void restartApp()}>
          Restart now
        </button>
      )}
    </div>
  );
}

/** Message for a failed "Add account" — worded specifically for the one failure users will actually hit. */
function describeAddAccountError(err: unknown): string {
  if (err instanceof IpcError) {
    if (err.isBusy) return BUSY_MESSAGE;
    if (err.isAlreadyRegistered) {
      return "That account is already here, so there was nothing to add.";
    }
    return err.detail ?? err.message;
  }
  return err instanceof Error ? err.message : "Couldn't add this account.";
}

/**
 * Message for a failed `interactiveLogin`, per the outcomes the interactive
 * sign-in contract distinguishes. Returns `null` for a cancellation — the
 * user just closed the terminal, which is not an error, so the caller must
 * render nothing rather than an alarming banner.
 */
export function describeInteractiveLoginError(err: unknown): string | null {
  if (err instanceof IpcError) {
    if (err.isBusy) return BUSY_MESSAGE;
    if (err.isCancelled) {
      return null;
    }
    if (err.isTimedOut) {
      return "The sign-in took too long, so nothing was added. Try again when you're ready.";
    }
    if (err.isPrerequisiteMissing) {
      // The backend names the directories it actually searched, and how to
      // point the app at a custom install — far more actionable than anything
      // this side could guess. Fall back only if `detail` is somehow absent.
      return (
        err.detail ??
        "Claude Code isn't installed, or CC Logins can't find it. Install it, then try again."
      );
    }
    if (err.isNoTerminalAvailable) {
      return "Couldn't open a sign-in window on this computer. Paste a key or token instead.";
    }
    if (err.isAlreadyRegistered) {
      return "That account is already here, so there was nothing to add.";
    }
    return err.detail ?? err.message;
  }
  return err instanceof Error ? err.message : "Couldn't sign in to a new account.";
}

/** Message for a failed "Add token". */
function describeAddTokenError(err: unknown): string {
  if (err instanceof IpcError) {
    if (err.isBusy) return BUSY_MESSAGE;
    return err.detail ?? err.message;
  }
  return err instanceof Error ? err.message : "Couldn't add this token.";
}

/** Message for a failed enable/disable — worded specifically when the backend refused to disable the active account. */
function describeEnableError(err: unknown, enabled: boolean): string {
  if (err instanceof IpcError) {
    if (err.isBusy) return BUSY_MESSAGE;
    if (!enabled && err.isCannotDisableActive) {
      return "This is the account in use. Switch to another one before pausing it.";
    }
    return err.detail ?? err.message;
  }
  return err instanceof Error ? err.message : `Couldn't ${enabled ? "resume" : "pause"} this account.`;
}

/** Message for a failed rename, reorder or remove. */
function describeAccountEditError(err: unknown, fallback: string): string {
  if (err instanceof IpcError) {
    if (err.isBusy) return BUSY_MESSAGE;
    if (err.isCannotRemoveActive) {
      return "This is the account in use. Switch to another one before removing it.";
    }
    return err.detail ?? err.message;
  }
  return err instanceof Error ? err.message : fallback;
}

/** Stays up, with no close button, for as long as the numbers are made up. */
function SampleDataBanner() {
  return (
    <div className="sample" role="status">
      Sample data. These are not your real accounts or usage.
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppContent />
      <Tooltip />
    </ToastProvider>
  );
}

function AppContent() {
  const [screen, setScreen] = useState<Screen>("home");
  const { snapshot, live, loading, error, refresh } = useSnapshot();
  const settings = useSettings();
  const daemon = useDaemonStatus();
  const toast = useToast();
  const now = useNow();
  // Mounted here and nowhere else: a second scheduler in another window would
  // double every check and could announce the same release twice.
  const update = useUpdate(settings.settings?.autoCheckUpdates ?? false, daemon.status?.phase ?? null);
  const theme = useTheme(settings);
  const prefs = settings.settings ?? DEFAULT_SETTINGS;
  const clockFormat = prefs.clockFormat;

  const [pendingAccount, setPendingAccount] = useState<number | null>(null);
  const [switchError, setSwitchError] = useState<RowError | null>(null);
  const [pendingAddAccount, setPendingAddAccount] = useState(false);
  const [addAccountError, setAddAccountError] = useState<string | null>(null);
  const [pendingInteractiveLogin, setPendingInteractiveLogin] = useState(false);
  const [interactiveLoginError, setInteractiveLoginError] = useState<string | null>(null);
  const [pendingReloginAccount, setPendingReloginAccount] = useState<number | null>(null);
  const [reloginError, setReloginError] = useState<RowError | null>(null);
  const [pendingAddToken, setPendingAddToken] = useState(false);
  const [addTokenError, setAddTokenError] = useState<string | null>(null);
  const [pendingEnableAccount, setPendingEnableAccount] = useState<number | null>(null);
  const [enableError, setEnableError] = useState<RowError | null>(null);
  const [pendingEdit, setPendingEdit] = useState(false);
  const [pendingWake, setPendingWake] = useState<string | null>(null);
  const [wakeError, setWakeError] = useState<{ envId: string; message: string } | null>(null);
  const [autoSwitchError, setAutoSwitchError] = useState<string | null>(null);

  const [sheet, setSheet] = useState<number | null>(null);
  const [addStep, setAddStep] = useState<AddStep | null>(null);
  /** The account being signed in to again, while the dialog is about that. */
  const [renewing, setRenewing] = useState<number | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [historyFocus, setHistoryFocus] = useState<{ accountNumber: number; nonce: number } | null>(null);
  /** First run goes on past the first account, until its steps are done or skipped. */
  const [guided, setGuided] = useState(false);

  // Every mutation returns the new Snapshot, shown at once. It stands in only
  // until the poller's next one lands.
  const [snapshotOverride, setOverride] = useState<Snapshot | null>(null);
  const setSnapshotOverride = useCallback((next: Snapshot) => withTransition(() => setOverride(next)), []);
  useEffect(() => {
    setOverride(null);
  }, [snapshot]);

  // The notch and the tray ask this window to show a screen (`app://navigate`).
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    onNavigate(({ view }) => {
      if (active) setScreen(view);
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

  const daemonPhase = daemon.status?.phase;
  const displaySnapshot: Snapshot | null = snapshotOverride ?? snapshot;
  useQuotaNotifications(displaySnapshot, daemonPhase, settings.settings, clockFormat);

  // They all touch one credential store behind one lock, so every mutating
  // button waits for the one in flight.
  const recoveryBlocked = daemonPhase?.kind === "recoveryRequired";
  const mutationInFlight =
    recoveryBlocked ||
    pendingAccount !== null ||
    pendingAddAccount ||
    pendingAddToken ||
    pendingInteractiveLogin ||
    pendingReloginAccount !== null ||
    pendingEnableAccount !== null ||
    pendingEdit ||
    pendingWake !== null;

  const accountsNow = useMemo(() => displaySnapshot?.environments.flatMap((e) => e.accounts) ?? [], [displaySnapshot]);
  useSignInNotices(accountsNow, settings.settings, now);

  // Nothing set up yet is a normal state, not an error.
  const notConfigured = error instanceof IpcError && error.isNotConfigured;
  const hasAccounts = !notConfigured && accountsNow.length > 0;
  const settled = notConfigured || (!loading && displaySnapshot !== null);
  useEffect(() => {
    if (settled && !hasAccounts) setGuided(true);
  }, [settled, hasAccounts]);

  const outlook = useForecast(accountsNow, prefs, daemonPhase, now, displaySnapshot);
  const active = accountsNow.find((a) => a.active) ?? null;
  const offline =
    error !== null ||
    (daemonPhase?.kind === "degraded" && daemonPhase.reason === "fetchFailed") ||
    (active !== null && isOutdated(active));

  // The ONLY call site for the mutating `switchAccount`. Reached from a click
  // (Home, the drawer, the palette, or Undo) — never from an effect, a timer,
  // or on mount.
  const unlistedRef = useRef<string | null>(null);
  const handleSwitch = useCallback(
    (accountNumber: number, options?: { undoable?: boolean }) => {
      const previous = accountsNow.find((a) => a.active) ?? null;
      const target = accountsNow.find((a) => a.number === accountNumber) ?? null;
      const left = unlistedRef.current;
      setPendingAccount(accountNumber);
      setSwitchError(null);
      switchAccount(accountNumber)
        .then((result) => {
          setSnapshotOverride(result);
          void refresh();
          // The backend adds an unlisted account before it switches away from it.
          const kept = previous ? undefined : result.environments.flatMap((e) => e.accounts).find((a) => !accountsNow.some((b) => b.number === a.number));
          if (!previous && target && (kept || left)) {
            toast.show({
              message: kept
                ? `You're on ${displayName(target)} now. ${displayName(kept)} was added to your list, so you can switch back.`
                : `You're on ${displayName(target)} now. ${maskEmail(left ?? "")} couldn't be added to your list, so sign in again to go back to it.`,
            });
          }
          if (options?.undoable !== false && previous && target) {
            toast.show({
              message: `You're on ${displayName(target)} now. Open chats follow on the next message.`,
              action: {
                label: `Back to ${displayName(previous)}`,
                run: () => switchRef.current(previous.number, { undoable: false }),
              },
            });
          }
        })
        .catch((err: unknown) => {
          const message =
            err instanceof IpcError && err.isBusy
              ? BUSY_MESSAGE
              : err instanceof IpcError && err.isReloginRequired
                ? "This account needs a fresh sign-in first. Sign in to it, then switch."
              : err instanceof Error
                ? err.message
                : "Couldn't switch accounts.";
          setSwitchError({ accountNumber, message });
        })
        .finally(() => setPendingAccount(null));
    },
    [accountsNow, refresh, toast],
  );
  // Undo re-enters the same handler. The ref keeps the toast's action pointing
  // at the latest version without the callback depending on itself.
  const switchRef = useRef(handleSwitch);
  useEffect(() => {
    switchRef.current = handleSwitch;
  }, [handleSwitch]);

  /** A paused account is resumed first: the one in use always takes its turn. */
  const handleUse = useCallback(
    (accountNumber: number) => {
      const target = accountsNow.find((a) => a.number === accountNumber);
      setSheet(null);
      if (target?.usageStatus !== "disabled") return handleSwitch(accountNumber);
      setPendingAccount(accountNumber);
      setSwitchError(null);
      setAccountEnabled(accountNumber, true)
        .then(() => handleSwitch(accountNumber))
        .catch((err: unknown) => {
          setSwitchError({ accountNumber, message: describeEnableError(err, true) });
          setPendingAccount(null);
        });
    },
    [accountsNow, handleSwitch],
  );

  const added = useCallback(
    (result: Snapshot) => {
      setSnapshotOverride(result);
      setAddStep(null);
      const before = new Set(accountsNow.map((a) => a.number));
      const accounts = result.environments.flatMap((e) => e.accounts);
      const fresh = accounts.find((a) => !before.has(a.number));
      const here = accounts.find((a) => a.active);
      toast.show({ message: fresh ? `Added ${displayName(fresh)}.` : here ? `${displayName(here)} was already here. Its saved sign-in is up to date now.` : "Account added." });
    },
    [toast, accountsNow],
  );

  // The ONLY call site for `addCurrentAccount`.
  const handleAddAccount = useCallback(() => {
    setPendingAddAccount(true);
    setAddAccountError(null);
    addCurrentAccount()
      .then(added)
      .catch((err: unknown) => {
        setAddAccountError(describeAddAccountError(err));
        setAddStep((step) => step ?? "pick");
      })
      .finally(() => setPendingAddAccount(false));
  }, [added]);

  const signingIn = pendingInteractiveLogin || pendingReloginAccount !== null;
  const handleCancelSignIn = useCallback(() => {
    cancelLogin().catch(() => toast.show({ message: "Couldn't cancel. Close the sign-in window instead." }));
  }, [toast]);

  // The ONLY call site for `interactiveLogin`.
  const handleInteractiveLogin = useCallback(() => {
    if (signingIn) return setAddStep("wait");
    setPendingInteractiveLogin(true);
    setInteractiveLoginError(null);
    setRenewing(null);
    setAddStep("wait");
    interactiveLogin()
      .then(added)
      .catch((err: unknown) => {
        // `null` means the user closed the window: not an error, so nothing is said.
        const message = describeInteractiveLoginError(err);
        if (message !== null) setInteractiveLoginError(message);
        else toast.show({ message: "The sign-in didn't finish, so nothing was added." });
        setAddStep(message === null ? null : "pick");
      })
      .finally(() => setPendingInteractiveLogin(false));
  }, [added, signingIn, toast]);

  const handleRelogin = useCallback((accountNumber: number) => {
    if (signingIn) return setAddStep("wait");
    setPendingReloginAccount(accountNumber);
    setReloginError(null);
    setRenewing(accountNumber);
    setAddStep("wait");
    reloginAccount(accountNumber)
      .then((result) => {
        setSnapshotOverride(result);
        setAddStep(null);
        const account = result.environments.flatMap((e) => e.accounts).find((a) => a.number === accountNumber);
        toast.show({ message: `${account ? displayName(account) : "The account"} is signed in again.` });
      })
      .catch((err: unknown) => {
        const message = describeInteractiveLoginError(err);
        if (message !== null) setReloginError({ accountNumber, message });
        else toast.show({ message: "The sign-in didn't finish, so nothing changed." });
        setAddStep(message === null ? null : "pick");
      })
      .finally(() => setPendingReloginAccount(null));
  }, [signingIn, toast]);

  // The ONLY call site for `addToken`, reached from the token form's submit.
  const handleAddToken = useCallback(async (token: string, email?: string, alias?: string) => {
    setPendingAddToken(true);
    setAddTokenError(null);
    try {
      added(await addToken(token, email, alias));
    } catch (err) {
      setAddTokenError(describeAddTokenError(err));
      throw err; // lets the form know not to close itself
    } finally {
      setPendingAddToken(false);
    }
  }, [added]);

  // The ONLY call site for `setAccountEnabled`.
  const handleSetEnabled = useCallback((accountNumber: number, enabled: boolean) => {
    setPendingEnableAccount(accountNumber);
    setEnableError(null);
    setAccountEnabled(accountNumber, enabled)
      .then((result) => setSnapshotOverride(result))
      .catch((err: unknown) => setEnableError({ accountNumber, message: describeEnableError(err, enabled) }))
      .finally(() => setPendingEnableAccount(null));
  }, []);

  /** Resolves on success; rejects with a readable Error the account panel shows. */
  const runEdit = useCallback(async (edit: () => Promise<Snapshot>, fallback: string) => {
    setPendingEdit(true);
    try {
      setSnapshotOverride(await edit());
    } catch (err) {
      throw new Error(describeAccountEditError(err, fallback));
    } finally {
      setPendingEdit(false);
    }
  }, []);

  const handleLink = useCallback(
    (path: string, accountNumber: number | null) => runEdit(() => linkFolder(path, accountNumber), "Couldn't change that folder."),
    [runEdit],
  );

  const handleRename = useCallback(
    (accountNumber: number, alias: string | null) => runEdit(() => setAccountAlias(accountNumber, alias), "Couldn't rename this account."),
    [runEdit],
  );

  const handleColour = useCallback(
    (accountNumber: number, colour: number) => runEdit(() => setAccountColour(accountNumber, colour), "Couldn't change the colour."),
    [runEdit],
  );

  const handleRemove = useCallback(
    async (accountNumber: number) => {
      const name = accountsNow.find((a) => a.number === accountNumber);
      await runEdit(() => removeAccount(accountNumber), "Couldn't remove this account.");
      setSheet(null);
      toast.show({ message: `${name ? displayName(name) : "The account"} is removed.` });
    },
    [accountsNow, runEdit, toast],
  );

  const handleReorder = useCallback(
    (order: number[]) => {
      runEdit(() => reorderAccounts(order), "Couldn't reorder accounts.").catch((err: unknown) => {
        toast.show({ message: err instanceof Error ? err.message : "Couldn't reorder accounts." });
      });
    },
    [runEdit, toast],
  );

  // The ONLY call site for `wakeEnvironment` — it boots a Linux VM, so only an explicit click reaches it.
  const handleWake = useCallback((envId: string) => {
    setPendingWake(envId);
    setWakeError(null);
    wakeEnvironment(envId)
      .then((result) => setSnapshotOverride(result))
      .catch((err: unknown) =>
        setWakeError({ envId, message: err instanceof IpcError ? (err.detail ?? err.message) : "Couldn't wake it." }),
      )
      .finally(() => setPendingWake(null));
  }, []);

  const setAutoSwitch = useCallback(
    (enabled: boolean) => {
      setAutoSwitchError(null);
      settings.update({ autoSwitchEnabled: enabled }).catch((err: unknown) => {
        setAutoSwitchError(err instanceof Error ? err.message : "Couldn't change that. Try again.");
      });
    },
    [settings.update],
  );

  const openHistoryFor = useCallback((accountNumber: number) => {
    setSheet(null);
    setHistoryFocus((prev) => ({ accountNumber, nonce: (prev?.nonce ?? 0) + 1 }));
    setScreen("history");
  }, []);

  // ⌘K / Ctrl+K anywhere in the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openAdd = useCallback((step: AddStep = "pick") => {
    if (signingIn) return setAddStep("wait");
    setRenewing(null);
    setAddAccountError(null);
    setInteractiveLoginError(null);
    setAddTokenError(null);
    setAddStep(step);
  }, [signingIn]);

  const hold = useCallback(() => {
    settings
      .snooze(3600)
      .then(() => toast.show({ message: `Staying on ${active ? displayName(active) : "this account"} for 1 hour.` }))
      .catch(() => toast.show({ message: "Couldn't stay on this account. Try again." }));
  }, [settings.snooze, toast, active]);
  const resume = useCallback(() => {
    settings.resume().catch(() => toast.show({ message: "Couldn't turn it back on. Try again." }));
  }, [settings.resume, toast]);
  const retry = useCallback(() => {
    refreshSnapshot()
      .catch(() => toast.show({ message: "Still can't reach Claude. CC Logins keeps trying." }))
      .finally(() => void refresh());
  }, [refresh, toast]);

  const phaseKind = daemonPhase?.kind;
  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [];
    for (const account of accountsNow) {
      if (mutationInFlight || !canSwitchTo(account, prefs.countFable ?? false)) continue;
      list.push({
        id: `switch-${account.number}`,
        group: "Switch to",
        icon: "refresh",
        label: `Switch to ${displayName(account)}`,
        meta: amountText(account, prefs.countFable ?? false, prefs.displayMode ?? "used") ?? undefined,
        keywords: [account.email, account.organizationName ?? ""],
        run: () => handleUse(account.number),
      });
    }
    for (const item of NAV_ITEMS) {
      if (NEEDS_ACCOUNT.includes(item.id) && !hasAccounts) continue;
      list.push({ id: `go-${item.id}`, group: "Go to", icon: item.icon, label: `Go to ${item.label}`, run: () => setScreen(item.id) });
    }
    for (const account of accountsNow) {
      list.push({
        id: `details-${account.number}`,
        group: "Go to",
        icon: "more",
        label: `${displayName(account)}, details`,
        run: () => {
          setScreen("home");
          setSheet(account.number);
        },
      });
    }
    const action = (id: string, icon: IconName, label: string, run: () => void) => list.push({ id, group: "Actions", icon, label, run });
    // With no account there is nothing to check and nobody to hold for.
    if (hasBackend() && hasAccounts) action("refresh", "refresh", "Check the numbers again", retry);
    if (phaseKind === "disabled") action("auto-on", "check", "Turn on auto-switch", () => setAutoSwitch(true));
    else if (phaseKind === "paused") action("auto-resume", "check", "Resume auto-switch", resume);
    else if (phaseKind && hasAccounts) {
      action("auto-hold", "check", "Stay on this account for 1 hour", hold);
      action("auto-off", "x", "Turn off auto-switch", () => setAutoSwitch(false));
    }
    if (!mutationInFlight) {
      action("add-current", "pc", "Add the sign-in already on this computer", handleAddAccount);
      action("add-signin", "plus", "Add an account", () => openAdd());
      action("add-token", "key", "Paste a key or token", () => openAdd("key"));
    }
    if (signingIn) action("cancel-signin", "x", "Cancel the sign-in", handleCancelSignIn);
    action("theme-day", "sun", "Light colours", () => theme.setTheme("day"));
    action("theme-night", "sun", "Dark colours", () => theme.setTheme("night"));
    action("theme-system", "sun", "Same colours as my computer", () => theme.setTheme("system"));
    action("quit", "x", "Quit CC Logins", () => void quitApp().catch(() => {}));
    return list;
  }, [accountsNow, hasAccounts, mutationInFlight, prefs, handleUse, phaseKind, setAutoSwitch, hold, resume, retry, handleAddAccount, handleInteractiveLogin, handleCancelSignIn, signingIn, openAdd, theme]);

  // Any place reporting a Claude Code sign-in means there is one. `undefined`
  // is "couldn't tell" and must not read as "no".
  const environments = displaySnapshot?.environments ?? [];
  const loginPresent = environments.some((e) => e.hasCredentials === true)
    ? true
    : environments.length > 0 && environments.every((e) => e.hasCredentials === false)
      ? false
      : undefined;

  const currentLogin = useCurrentLogin(displaySnapshot, addStep);
  const unlisted = currentLogin && currentLogin.accountNumber === null ? currentLogin.email : null;
  unlistedRef.current = unlisted;

  const errors = [switchError, enableError, reloginError].filter((e): e is RowError => e !== null);
  const sheetAccount = accountsNow.find((a) => a.number === sheet) ?? null;
  const renewingAccount = accountsNow.find((a) => a.number === renewing) ?? null;

  let content: ReactNode;
  if (screen === "settings") {
    content = (
      <SettingsScreen
        runtime={settings}
        theme={theme.theme}
        onThemeChange={theme.setTheme}
        themeError={theme.error}
        update={update}
        snapshot={displaySnapshot}
        outlook={outlook}
        onAutoSwitch={setAutoSwitch}
        locked={mutationInFlight}
        recoveryBlocked={recoveryBlocked}
        onWake={handleWake}
        pendingWake={pendingWake}
        wakeError={wakeError}
      />
    );
  } else if (!settled && !displaySnapshot && error === null) {
    content = <LoadingPane label="Reading your accounts" />;
  } else if (!notConfigured && !displaySnapshot) {
    content = (
      <div className="top">
        <div>
          <h1>Can&apos;t load your accounts</h1>
          <p>{error?.message ?? "Something went wrong."}</p>
        </div>
        <div className="row">
          <button type="button" className="btn p" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      </div>
    );
  } else if (!hasAccounts || (guided && screen === "home")) {
    content = (
      <FirstRunScreen
        accounts={notConfigured ? [] : accountsNow}
        outlook={outlook}
        auto={prefs.autoSwitchEnabled}
        onAction={(action) => (action === "signIn" ? handleInteractiveLogin() : action === "addCurrent" ? handleAddAccount() : setAutoSwitch(true))}
        onUseKey={() => openAdd("key")}
        onDone={() => setGuided(false)}
        pending={pendingInteractiveLogin ? "signIn" : pendingAddAccount ? "addCurrent" : null}
        error={interactiveLoginError ?? addAccountError ?? autoSwitchError}
        loginPresent={loginPresent}
        currentLogin={currentLogin}
      />
    );
  } else if (screen === "folders") {
    content = <FoldersScreen accounts={accountsNow} locked={mutationInFlight} onLink={handleLink} hasWsl={environments.some((e) => e.kind === "wsl")} />;
  } else if (screen === "history" && displaySnapshot) {
    content = (
      <UsageScreen
        accounts={accountsNow}
        focus={historyFocus}
        refreshKey={displaySnapshot}
        threshold={prefs.threshold}
        onOpen={setSheet}
        onSetEnabled={handleSetEnabled}
        locked={mutationInFlight}
      />
    );
  } else {
    content = (
      <HomeScreen
        accounts={accountsNow}
        outlook={outlook}
        phase={daemonPhase}
        auto={prefs.autoSwitchEnabled}
        countFable={prefs.countFable ?? false}
        now={now}
        offline={offline}
        locked={mutationInFlight}
        waiting={signingIn}
        unlisted={unlisted}
        switching={pendingAccount}
        signingIn={pendingReloginAccount}
        errors={errors}
        actions={{
          add: () => openAdd(),
          addCurrent: handleAddAccount,
          open: setSheet,
          switchTo: handleUse,
          signIn: handleRelogin,
          restart: () => void restartApp().catch(() => toast.show({ message: "Couldn't restart. Quit CC Logins and open it again." })),
          retry,
          stay: hold,
          autoOn: () => setAutoSwitch(true),
          resume,
        }}
      />
    );
  }

  const phaseLabel = daemonPhaseLabel(daemonPhase, prefs.strategy);
  const phaseUntil = daemonPhase?.kind === "paused" || daemonPhase?.kind === "cooldown" ? clockAt(Date.parse(daemonPhase.until), clockFormat) : null;

  return (
    <ClockFormatProvider value={clockFormat}>
      <DisplayModeProvider value={prefs.displayMode ?? "used"}>
        <div className={`win${offline ? " stale" : ""}`}>
          {displaySnapshot && !live && <SampleDataBanner />}
          {/* Settings, search and Quit stay in reach even with no account, or the app would be a trap. */}
          <nav className="nav" aria-label="Main">
            {NAV_ITEMS.filter((item) => hasAccounts || !NEEDS_ACCOUNT.includes(item.id)).map((item) => (
              <button
                key={item.id}
                type="button"
                className="tab"
                aria-current={screen === item.id ? "page" : undefined}
                onClick={() => setScreen(item.id)}
              >
                <Icon name={item.icon} />
                {item.label}
                {item.id === "settings" && update.available && (
                  <span className="pill" title={update.status?.kind === "available" ? `Version ${update.status.version} is ready, under About` : undefined}>
                    Update
                  </span>
                )}
              </button>
            ))}
            <span className="sp" />
            <button type="button" className="btn q" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Control+K Meta+K">
              <Icon name="search" />
              <span className="m">Search</span>
              <span className="kbd" aria-hidden="true">
                {MOD_KEY} K
              </span>
            </button>
            {hasAccounts && (
              <div className="nav-auto" data-tip={`Moves you to another account before this one runs out\n${phaseLabel}${phaseUntil ? ` (until ${phaseUntil})` : ""}`}>
                <span aria-hidden="true">Auto-switch</span>
                <span className="sr" role="status">
                  {phaseLabel}
                </span>
                <Toggle
                  checked={prefs.autoSwitchEnabled}
                  ariaLabel="Auto-switch"
                  disabled={recoveryBlocked || settings.settings === null}
                  onChange={setAutoSwitch}
                />
              </div>
            )}
          </nav>
          {autoSwitchError && (
            <p className="err nav-note" role="alert">
              {autoSwitchError}
            </p>
          )}
          <main className="main" key={screen}>
            {recoveryBlocked && screen !== "home" && <MainRecoveryBanner phase={daemonPhase} />}
            {content}
          </main>
        </div>

        <AccountSheet
          account={sheetAccount}
          accounts={accountsNow}
          now={now}
          countFable={prefs.countFable ?? false}
          locked={mutationInFlight}
          error={errors.find((e) => e.accountNumber === sheet)?.message ?? null}
          onClose={() => setSheet(null)}
          onSwitch={() => sheet !== null && handleUse(sheet)}
          onSignIn={() => {
            if (sheet === null) return;
            setSheet(null);
            handleRelogin(sheet);
          }}
          onSetEnabled={(enabled) => sheet !== null && handleSetEnabled(sheet, enabled)}
          onRename={(name) => (sheet === null ? Promise.resolve() : handleRename(sheet, name))}
          onColour={(colour) => (sheet === null ? Promise.resolve() : handleColour(sheet, colour))}
          onRemove={() => (sheet === null ? Promise.resolve() : handleRemove(sheet))}
          onMove={(direction) => sheet !== null && handleReorder(moveInOrder(accountsNow, sheet, direction))}
          onHistory={() => sheet !== null && openHistoryFor(sheet)}
        />
        <AddAccountDialog
          step={addStep}
          renewing={renewingAccount ? displayName(renewingAccount) : null}
          loginPresent={loginPresent}
          currentLogin={currentLogin}
          pending={pendingAddAccount ? "current" : pendingAddToken ? "token" : null}
          error={renewing !== null ? (reloginError?.message ?? null) : addStep === "key" ? addTokenError : (interactiveLoginError ?? addAccountError)}
          onStep={setAddStep}
          onClose={() => setAddStep(null)}
          onCancelSignIn={handleCancelSignIn}
          onSignIn={() => (renewing !== null ? handleRelogin(renewing) : handleInteractiveLogin())}
          onAddCurrent={handleAddAccount}
          onAddToken={handleAddToken}
        />
        {paletteOpen && (
          <Suspense fallback={null}>
            <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />
          </Suspense>
        )}
      </DisplayModeProvider>
    </ClockFormatProvider>
  );
}
