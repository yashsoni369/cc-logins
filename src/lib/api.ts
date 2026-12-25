/**
 * The single seam between the UI and the Rust backend.
 *
 * Nothing else in `src/` may call `invoke` directly. Everything goes through
 * here so there is exactly one place that knows the command names, one place
 * that decodes backend errors, and one place that decides what happens when
 * there is no backend at all.
 *
 * ## Running without Tauri
 *
 * `pnpm dev` serves this app in a plain browser, where the Tauri runtime does
 * not exist and `invoke` is undefined. That is a legitimate way to work on the
 * UI, so instead of throwing, every reader falls back to `mockSnapshot` and
 * flags it. The UI can then say plainly that it is showing sample data rather
 * than quietly presenting fiction as if it were the user's real accounts.
 *
 * Writers do NOT fall back. Pretending a switch succeeded when no backend
 * exists would be a lie about something that touches credentials.
 */

import type {
  Account,
  AccountDialogStatus,
  ClaudeBinaryStatus,
  DaemonStatus,
  DataLocations,
  DayStat,
  Environment,
  HistorySummary,
  MainView,
  NotchMode,
  NotchStatus,
  NudgeStep,
  Sample,
  Settings,
  SettingsPatch,
  SettingsSnapshot,
  Snapshot,
} from "@/types";
import { stableKey } from "@/types";
import { mockHistoryRanges, mockSnapshot, type HistoryRangeId } from "@/lib/mock";

/**
 * Tagged error from the Rust side. Mirrors `commands::IpcError` exactly — one
 * TypeScript member per Rust variant, kept in the same order.
 *
 * `kind` is the whole contract: callers branch on it, never on `detail`.
 * `detail` is free text for humans and logs (shown as a last-resort message
 * when no `kind`-specific copy applies) — rewording it on the Rust side must
 * never change what the UI does.
 */
export type IpcErrorKind =
  | "notConfigured"
  | "unreachable"
  | "credential"
  | "busy"
  | "cancelled"
  | "timedOut"
  | "prerequisiteMissing"
  | "noTerminalAvailable"
  | "alreadyRegistered"
  | "cannotDisableActive"
  | "cannotRemoveActive"
  | "invalidInput"
  | "reloginRequired"
  | "recoveryRequired"
  | "settingsConflict"
  | "internal";

export class IpcError extends Error {
  readonly kind: IpcErrorKind;
  readonly detail?: string;
  readonly expectedRevision?: number;
  readonly actualRevision?: number;

  constructor(kind: IpcErrorKind, rawDetail?: unknown) {
    const detail = typeof rawDetail === "string" ? rawDetail : undefined;
    super(detail ? `${kind}: ${detail}` : kind);
    this.name = "IpcError";
    this.kind = kind;
    this.detail = detail;
    if (kind === "settingsConflict" && rawDetail && typeof rawDetail === "object") {
      const conflict = rawDetail as { expectedRevision?: unknown; actualRevision?: unknown };
      if (typeof conflict.expectedRevision === "number") {
        this.expectedRevision = conflict.expectedRevision;
      }
      if (typeof conflict.actualRevision === "number") {
        this.actualRevision = conflict.actualRevision;
      }
    }
  }

  /** No accounts are managed yet. A normal first-run state, not a failure. */
  get isNotConfigured() {
    return this.kind === "notConfigured";
  }

  /** A lock is held elsewhere — another process is mid-operation on the same store. */
  get isBusy() {
    return this.kind === "busy";
  }

  /**
   * The interactive login's terminal closed before any credential appeared.
   * The ordinary "changed their mind" outcome, not a failure — callers must
   * render nothing for this, not a banner.
   */
  get isCancelled() {
    return this.kind === "cancelled";
  }

  /** The interactive login did not complete within its time budget. */
  get isTimedOut() {
    return this.kind === "timedOut";
  }

  /** Something the operation depends on is missing — e.g. `claude` not on PATH. */
  get isPrerequisiteMissing() {
    return this.kind === "prerequisiteMissing";
  }

  /** No terminal emulator could be launched (Linux only). */
  get isNoTerminalAvailable() {
    return this.kind === "noTerminalAvailable";
  }

  /** The login/credential being added is already registered under another slot. */
  get isAlreadyRegistered() {
    return this.kind === "alreadyRegistered";
  }

  /** Refused to disable the currently-active account. */
  get isCannotDisableActive() {
    return this.kind === "cannotDisableActive";
  }

  /** Refused to remove the currently-active account. */
  get isCannotRemoveActive() {
    return this.kind === "cannotRemoveActive";
  }

  /** The request itself was malformed, e.g. a name longer than 40 characters. */
  get isInvalidInput() {
    return this.kind === "invalidInput";
  }

  /** The selected account needs a fresh interactive login before activation. */
  get isReloginRequired() {
    return this.kind === "reloginRequired";
  }

  get isRecoveryRequired() {
    return this.kind === "recoveryRequired";
  }
}

function toIpcError(raw: unknown): IpcError {
  if (raw && typeof raw === "object" && "kind" in raw) {
    const { kind, detail } = raw as { kind: IpcErrorKind; detail?: unknown };
    return new IpcError(kind, detail);
  }
  return new IpcError("internal", String(raw));
}

/** True when running inside the Tauri shell rather than a plain browser. */
export function hasBackend(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<T> {
  // Imported lazily so a plain-browser session never even loads the Tauri API.
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    // Without headers the call is exactly `invoke(command, args)`.
    return await (headers ? invoke<T>(command, args, { headers }) : invoke<T>(command, args));
  } catch (raw) {
    throw toIpcError(raw);
  }
}

/** What a reader returned, and whether it is real. */
export interface Sourced<T> {
  data: T;
  /** False when this is `mock.ts` sample data because no backend was present. */
  live: boolean;
}

// ─── readers ─────────────────────────────────────────────────────────────────
// Safe to call on a timer. These never mutate credential state.

/** Accounts without usage. Fast and offline — paints the first frame. */
export async function getAccounts(): Promise<Sourced<Account[]>> {
  if (!hasBackend()) {
    return { data: mockSnapshot.environments.flatMap((e) => e.accounts), live: false };
  }
  return { data: await call<Account[]>("accounts"), live: true };
}

/**
 * Accounts plus freshly-fetched usage and detected environments.
 *
 * The backend degrades rather than fails: if usage cannot be fetched, accounts
 * still return with last-known values and a stale status, so callers should
 * render what they get rather than treating partial data as an error.
 */
export async function getSnapshot(): Promise<Sourced<Snapshot>> {
  if (!hasBackend()) {
    return { data: mockSnapshot, live: false };
  }
  return { data: await call<Snapshot>("snapshot"), live: true };
}

/** Outcome of a user-pressed Refresh. Mirrors `commands::RefreshResult`. */
export interface RefreshResult {
  snapshot: Snapshot;
  /**
   * False when the backend's cooldown was still running and `snapshot` is the
   * value it already held. Reported separately from the numbers themselves
   * because a real fetch returning unchanged usage is a different event from
   * a fetch that never happened, and the UI must not imply the first when it
   * got the second.
   */
  refreshed: boolean;
  /** Seconds until pressing Refresh will actually fetch again. */
  retryAfterSeconds: number;
}

/**
 * Fetch usage now, at the user's request.
 *
 * The poll cadence is fixed in the backend, so this is the way to get a
 * current reading on demand. The backend throttles it (see
 * `commands::MANUAL_REFRESH_COOLDOWN`) because it spends from the same
 * per-token request budget the snapshot cache exists to protect; when the
 * cooldown is active it returns the held snapshot with `refreshed: false`
 * rather than failing.
 *
 * Throws with no backend instead of returning mock data: this is an action the
 * user explicitly took, and silently reporting a refresh that never happened
 * would be the same lie `saveSettings` refuses to tell.
 */
export async function refreshSnapshot(): Promise<RefreshResult> {
  return call<RefreshResult>("refresh_snapshot");
}

/**
 * Detected credential realms.
 *
 * Never starts a stopped WSL distro — a stopped one comes back `asleep` with
 * no filesystem access performed, because touching a `\\wsl$` path boots the VM.
 */
export async function getEnvironments(): Promise<Sourced<Environment[]>> {
  if (!hasBackend()) {
    return { data: mockSnapshot.environments, live: false };
  }
  return { data: await call<Environment[]>("environments"), live: true };
}

// ─── events ──────────────────────────────────────────────────────────────
// The Rust poller (`src-tauri/src/poller.rs`) is the single owner of usage
// fetching: it runs one adaptive-cadence loop against the per-token-budgeted
// usage endpoint and pushes results out via Tauri events. Nothing in `src/`
// may start its own polling timer against a usage-fetching command — that
// would spend the same budget the poller's cadence exists to protect a
// second (or third — main window and popover both mount) time.

/** Unsubscribe function returned by an `on*` subscription below. */
export type Unlisten = () => void;

/**
 * Subscribes to `snapshot://updated`, emitted after every successful poller
 * tick with the freshly-fetched `Snapshot`. This is how the UI stays current
 * without polling on its own timer — see `src/lib/useSnapshot.ts`.
 *
 * No-op (resolves to a no-op unlisten) when there is no backend: a plain
 * browser session has no poller emitting anything to subscribe to.
 */
export async function onSnapshotUpdated(handler: (snapshot: Snapshot) => void): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<Snapshot>("snapshot://updated", (event) => handler(event.payload));
}

export async function onSettingsUpdated(
  handler: (snapshot: SettingsSnapshot) => void,
): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<SettingsSnapshot>("settings://updated", (event) => handler(event.payload));
}

export async function onDaemonStatusUpdated(
  handler: (status: DaemonStatus) => void,
): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<DaemonStatus>("daemon://status", (event) => handler(event.payload));
}

/**
 * Subscribes to `notch://status`, emitted by the backend whenever the notch's
 * status changes. No-op without a backend.
 */
export async function onNotchStatus(handler: (status: NotchStatus) => void): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<NotchStatus>("notch://status", (event) => handler(event.payload));
}

/**
 * Subscribes to `notch://pointer`: the pointer entered or left the notch, or
 * moved on or off its grip. Sent on macOS only, where a window of an inactive
 * app gets no hover events.
 */
export async function onNotchPointer(handler: (pointer: NotchPointer) => void): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<NotchPointer>("notch://pointer", (event) => handler(event.payload));
}

/**
 * Subscribes to `notch://menu-closed`: the native notch menu is gone (an item
 * was chosen or it was dismissed). The handler gets no argument.
 *
 * The event carries the id of the menu request that it ends (see
 * [`notchShowMenu`]), or `null` from a backend that does not tag them. A
 * numbered end of a menu that is not the latest one this page asked for is
 * dropped: it is a late announcement of an earlier menu, and must not release
 * whatever the current menu holds (R5). An untagged one always counts, which
 * is how it worked before ids. No-op without a backend.
 */
export async function onNotchMenuClosed(handler: () => void): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<number | null>("notch://menu-closed", (event) => {
    const request = event.payload;
    if (typeof request === "number" && request !== lastMenuRequest) return;
    handler();
  });
}

/**
 * Subscribes to `app://navigate`: another window asks the main window to show
 * one of its screens.
 */
export async function onNavigate(handler: (navigate: NavigatePayload) => void): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<NavigatePayload>("app://navigate", (event) => handler(event.payload));
}

// ─── writers ─────────────────────────────────────────────────────────────────
// These change which login Claude Code uses. Never call from a poller, and
// never from a render path — only from an explicit user action.

/**
 * Switch the live login. Returns the post-switch snapshot so the UI never has
 * to guess what happened.
 *
 * Throws rather than falling back when there is no backend: silently reporting
 * success for a credential operation that did not happen would be a lie.
 */
export async function switchAccount(accountNumber: number): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError(
      "internal",
      "Not running in the desktop app, so accounts cannot be switched.",
    );
  }
  return call<Snapshot>("switch_account", { accountNumber });
}

/**
 * Registers whichever Claude Code login is currently active as a new slot.
 * Needs no interactive auth from this app — the user signs in with Claude
 * Code normally first, and this just captures that live login. Fails (kind
 * `"credential"` in practice) if that login is already registered.
 *
 * Throws rather than falling back when there is no backend, exactly like
 * `switchAccount`: silently reporting a registration that did not happen
 * would be a lie about something that touches credentials.
 */
export async function addCurrentAccount(alias?: string): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError(
      "internal",
      "Not running in the desktop app, so an account cannot be added.",
    );
  }
  return call<Snapshot>("add_current_account", { alias });
}

/**
 * Opens a real terminal running `claude auth login` against a throwaway
 * config directory, waits for the user to complete the browser OAuth round
 * trip, captures the resulting credential, and registers it as a new
 * account. The user's currently-active login is never touched — closing the
 * terminal at any point cancels safely, with nothing added and nothing else
 * affected.
 *
 * Can fail (via `IpcError.detail`) for several distinct reasons callers
 * should surface differently: the user cancelling by closing the terminal
 * (not an error — return to rest quietly), a 10-minute timeout, `claude` not
 * being on PATH, no terminal emulator being available (Linux only — "Add
 * token" is the fallback there), or the resulting account already being
 * registered.
 *
 * Throws rather than falling back when there is no backend, exactly like
 * `switchAccount` and `addCurrentAccount`: silently reporting a sign-in that
 * did not happen would be a lie about something that touches credentials.
 */
export async function interactiveLogin(alias?: string): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError(
      "internal",
      "Not running in the desktop app, so a new sign-in cannot be started.",
    );
  }
  return call<Snapshot>("interactive_login", { alias });
}

/**
 * Re-authenticate one existing account in place. The backend proves the
 * isolated login belongs to `accountNumber`; a different or unresolved
 * identity is rejected before any stored credential is changed.
 */
export async function reloginAccount(accountNumber: number): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError(
      "internal",
      "Not running in the desktop app, so an account cannot be re-authenticated.",
    );
  }
  return call<Snapshot>("relogin_account", { accountNumber });
}

/**
 * Registers an account from a pasted setup-token or API key rather than a
 * live Claude Code session. The token only ever passes through here on its
 * way to the backend — callers must not log, echo, or hold onto it.
 *
 * Throws rather than falling back when there is no backend, exactly like
 * `switchAccount`.
 */
export async function addToken(token: string, email?: string, alias?: string): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError(
      "internal",
      "Not running in the desktop app, so a token cannot be added.",
    );
  }
  return call<Snapshot>("add_token", { token, email, alias });
}

/**
 * Holds an account out of (or back into) auto-rotation. Disabling the
 * currently-active account is refused by the backend — callers should
 * surface that refusal specifically rather than as a generic failure.
 *
 * Throws rather than falling back when there is no backend, exactly like
 * `switchAccount`.
 */
export async function setAccountEnabled(accountNumber: number, enabled: boolean): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError(
      "internal",
      "Not running in the desktop app, so accounts cannot be changed.",
    );
  }
  return call<Snapshot>("set_account_enabled", { accountNumber, enabled });
}

/**
 * Sets (or, with `null`, clears) an API account's monthly limit and prepaid
 * balance, in dollars.
 */
export async function setBillingLimits(
  accountNumber: number,
  monthlyLimitUsd: number | null,
  prepaidBalanceUsd: number | null,
): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so limits cannot be saved.");
  }
  return call<Snapshot>("set_billing_limits", { accountNumber, monthlyLimitUsd, prepaidBalanceUsd });
}

/**
 * Saves (or, with `null`, forgets) the Admin key an API account's spend is
 * read with. The backend checks the key with one cost-report read first and
 * refuses one that cannot read it (`invalidInput`).
 */
export async function setBillingKey(accountNumber: number, key: string | null): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so a key cannot be saved.");
  }
  return call<Snapshot>("set_billing_key", { accountNumber, key });
}

/** Re-reads spend for every API account now. */
export async function refreshBilling(): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so spend cannot be read.");
  }
  return call<Snapshot>("refresh_billing");
}

/**
 * Renames an account. `null` or a blank string clears the name so the masked
 * email shows again; names over 40 characters are refused (`invalidInput`).
 *
 * Throws rather than falling back when there is no backend, exactly like
 * `switchAccount`.
 */
export async function setAccountAlias(accountNumber: number, alias: string | null): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so accounts cannot be renamed.");
  }
  const trimmed = alias?.trim() ?? "";
  return call<Snapshot>("set_account_alias", { accountNumber, alias: trimmed === "" ? null : trimmed });
}

/** Stops sign-in renewals and waits for a running one, before an update; `false` allows them again. */
export async function holdRenewals(hold: boolean): Promise<void> {
  await call<void>("hold_renewals", { hold });
}

/** Sets (or, with `null`, clears) an account's colour, 1..5. */
export async function setAccountColour(accountNumber: number, colour: number | null): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so colours cannot be saved.");
  }
  return call<Snapshot>("set_account_colour", { accountNumber, colour });
}

/**
 * Removes an account from this app's own store. Claude Code's live login is
 * never touched, and removing the account in use is refused
 * (`cannotRemoveActive`) — switch away first.
 */
export async function removeAccount(accountNumber: number): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so accounts cannot be removed.");
  }
  return call<Snapshot>("remove_account", { accountNumber });
}

/**
 * Sets the account order. This is the backend's rotation order too, so the
 * "next available" strategy follows it. `order` must list every slot once.
 */
export async function reorderAccounts(order: number[]): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so accounts cannot be reordered.");
  }
  return call<Snapshot>("reorder_accounts", { order });
}

/**
 * Starts a stopped WSL distro and checks it for a Claude Code login. The only
 * call allowed to boot a Linux VM, so it is wired to an explicit button only —
 * never an effect or a timer.
 */
export async function wakeEnvironment(envId: string): Promise<Snapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so a WSL distro cannot be started.");
  }
  return call<Snapshot>("wake_environment", { envId });
}


// ─── history (read-only) ───────────────────────────────────────────────────
// Backed by a local SQLite store the desktop app writes to as it polls.
// Never available without a backend, so every reader here degrades to
// `mockHistoryRanges` — the same fixture the History screen used before it
// was wired up — flagged `live: false` like every other sample fallback.

/** Stable keys of `mockSnapshot`'s accounts, in order, computed once and reused. */
let mockAccountKeysPromise: Promise<string[]> | null = null;
function mockAccountKeys(): Promise<string[]> {
  mockAccountKeysPromise ??= Promise.all(
    mockSnapshot.environments.flatMap((e) => e.accounts).map((a) => stableKey(a)),
  );
  return mockAccountKeysPromise;
}

function rangeIdForDays(days: number): HistoryRangeId {
  if (days <= 7) return "7d";
  if (days <= 30) return "30d";
  return "90d";
}

/** Turns one `mockHistoryRanges` account series into `DayStat[]`, dated backward from today. */
function mockDayStats(data: readonly number[]): DayStat[] {
  const today = new Date();
  return data.map((pct, i) => {
    const offset = data.length - 1 - i;
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    d.setUTCDate(d.getUTCDate() - offset);
    return {
      day: d.toISOString().slice(0, 10),
      minPct: pct,
      maxPct: pct,
      avgPct: pct,
      sampleCount: 1,
    };
  });
}

/**
 * Plausible intraday samples for the sample-data path, every 15 minutes over
 * the trailing `hours`. Deterministic — seeded off the account key rather than
 * `Math.random()`, so the demo charts don't reshuffle on every render.
 *
 * The 5-hour series is deliberately a sawtooth (it resets every 5 hours) while
 * the 7-day series only climbs: that contrast is exactly what the account view
 * exists to show, so the fixture has to exhibit it.
 */
function mockSamples(accountKey: string, hours: number): Sample[] {
  let seed = 0;
  for (const ch of accountKey) seed = (seed * 31 + ch.charCodeAt(0)) % 997;

  const stepMinutes = 15;
  const count = Math.max(1, Math.round((hours * 60) / stepMinutes));
  const now = Date.now();

  return Array.from({ length: count }, (_, i) => {
    const minutesAgo = (count - 1 - i) * stepMinutes;
    const t = new Date(now - minutesAgo * 60_000);
    // Cheap deterministic jitter — a sine keyed off the seed, not randomness.
    const wobble = Math.sin((i + seed) / 6) * 9;
    const fiveHour = Math.max(0, Math.min(100, ((i * stepMinutes) % 300) / 3 + wobble + 12));
    const sevenDay = Math.max(0, Math.min(100, 18 + (i / count) * 46 + wobble / 3 + (seed % 11)));
    return {
      accountKey,
      timestamp: t.toISOString(),
      fiveHourPct: Math.round(fiveHour * 10) / 10,
      sevenDayPct: Math.round(sevenDay * 10) / 10,
      bindingPct: Math.round(Math.max(fiveHour, sevenDay) * 10) / 10,
      scoped: [{ name: "Opus", pct: Math.round(sevenDay * 0.8 * 10) / 10 }],
    };
  });
}

/** Headline figures backing the History screen's stat row. `null` when there is no history yet. */
export async function historySummary(days?: number): Promise<Sourced<HistorySummary | null>> {
  if (!hasBackend()) {
    const range = mockHistoryRanges.find((r) => r.id === rangeIdForDays(days ?? 30));
    const data = range
      ? {
          weeklyAveragePct: range.stats.weeklyAveragePct,
          timesAt100Pct: range.stats.limitsHit,
          busiestWeekday: range.stats.busiestDay,
        }
      : null;
    return { data, live: false };
  }
  return { data: await call<HistorySummary | null>("history_summary", { days }), live: true };
}

/**
 * Per-day min/max/avg for one account, keyed by `stableKey(account)`. Empty
 * when that account has no recorded history yet — a normal state for a
 * freshly added account, not an error.
 */
export async function historySeries(accountKey: string, days?: number): Promise<Sourced<DayStat[]>> {
  if (!hasBackend()) {
    const keys = await mockAccountKeys();
    const index = keys.indexOf(accountKey);
    const range = mockHistoryRanges.find((r) => r.id === rangeIdForDays(days ?? 30));
    const series = index === -1 ? undefined : range?.series[index];
    return { data: series ? mockDayStats(series.data) : [], live: false };
  }
  return { data: await call<DayStat[]>("history_series", { accountKey, days }), live: true };
}

/**
 * Individual measurements for one account over the trailing `hours`, with
 * their 5h/7d split and per-model windows intact — the resolution
 * `historySeries` averages away. Backs the Dashboard's account view.
 *
 * Empty when the account has no recorded history yet, matching
 * `historySeries`: nothing to chart is a normal state, not an error.
 */
export async function historySamples(accountKey: string, hours?: number): Promise<Sourced<Sample[]>> {
  if (!hasBackend()) {
    const keys = await mockAccountKeys();
    const index = keys.indexOf(accountKey);
    return { data: index === -1 ? [] : mockSamples(accountKey, hours ?? 24), live: false };
  }
  return { data: await call<Sample[]>("history_samples", { accountKey, hours }), live: true };
}

/**
 * Whether the history subsystem is actually up this session. The backend
 * still runs without it (a corrupt or unwritable database must not stop the
 * app from starting), so this can be `false` even with a real backend
 * present — the History screen must be able to say "no history yet" plainly
 * rather than render an empty chart that reads as zero usage.
 */
export async function historyAvailable(): Promise<Sourced<boolean>> {
  if (!hasBackend()) return { data: false, live: false };
  return { data: await call<boolean>("history_available"), live: true };
}

// ─── settings ────────────────────────────────────────────────────────────

/** Mirrors `Settings::default()` in `src-tauri/src/settings.rs`. */
export const DEFAULT_SETTINGS: Settings = {
  autoSwitchEnabled: false,
  autoSwitchPausedUntil: null,
  threshold: 90,
  cooldownSeconds: 300,
  hysteresisPct: 10,
  unhealthyTicks: 3,
  strategy: "most-headroom",
  graceSeconds: 60,
  notifyOnSwitch: true,
  notifyOnExhausted: true,
  notifyOnExpiry: false,
  startAtLogin: false,
  autoCheckUpdates: true,
  historyRetentionDays: 14,
  theme: "system",
  clockFormat: "system",
  claudeBinaryPath: null,
  displayMode: "used",
  notchEnabled: true,
  notchOffset: null,
};

/** Current settings. Falls back to the same defaults the backend ships with. */
export async function getSettingsSnapshot(): Promise<Sourced<SettingsSnapshot>> {
  if (!hasBackend()) {
    return { data: { revision: 0, settings: DEFAULT_SETTINGS }, live: false };
  }
  return { data: await call<SettingsSnapshot>("get_settings"), live: true };
}

/**
 * Persist settings. Returns the values the backend actually saved, which are
 * clamped (threshold to 50..99, interval to 15..3600, etc.) and may not
 * match what was sent — callers must render this return value, not their
 * request, or the UI would show a number that was never actually saved.
 *
 * Throws rather than falling back when there is no backend, exactly like
 * `switchAccount`: silently reporting a save that did not happen would be a
 * lie about something the user just explicitly asked to persist.
 */
export async function updateSettings(
  expectedRevision: number,
  patch: SettingsPatch,
): Promise<SettingsSnapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so settings cannot be saved.");
  }
  return call<SettingsSnapshot>("update_settings", {
    input: { expectedRevision, patch },
  });
}

export async function snoozeAutoSwitch(durationSeconds: number): Promise<SettingsSnapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so settings cannot be saved.");
  }
  return call<SettingsSnapshot>("snooze_auto_switch", {
    input: { durationSeconds },
  });
}

export async function resumeAutoSwitch(): Promise<SettingsSnapshot> {
  if (!hasBackend()) {
    throw new IpcError("internal", "Not running in the desktop app, so settings cannot be saved.");
  }
  return call<SettingsSnapshot>("resume_auto_switch");
}

export async function getDaemonStatus(): Promise<Sourced<DaemonStatus>> {
  if (!hasBackend()) {
    return {
      data: {
        revision: 0,
        policyRevision: 0,
        phase: { kind: "disabled" },
        updatedAt: new Date(0).toISOString(),
      },
      live: false,
    };
  }
  return { data: await call<DaemonStatus>("get_daemon_status"), live: true };
}

// ─── notch ───────────────────────────────────────────────────────────────────
// The notch window's commands. Unlike the writers above these touch no
// credentials, only a window and one position setting, so without a backend
// (a plain browser showing sample data) they quietly do nothing instead of
// throwing: the notch page is meant to be viewable there.

/** Payload of `notch://pointer`. */
export interface NotchPointer {
  inside: boolean;
  /** Inside, and within the bottom 14 logical px of the window: the drag grip. */
  overGrip: boolean;
}

/** Payload of `app://navigate`. */
export interface NavigatePayload {
  view: MainView;
}

/** What the notch reports with no backend: on, centred, collapsed, not yet shown. */
const SAMPLE_NOTCH_STATUS: NotchStatus = {
  supported: true,
  enabled: true,
  active: false,
  reason: null,
  shape: "curved",
  offset: null,
  mode: "collapsed",
};

export async function getNotchStatus(): Promise<Sourced<NotchStatus>> {
  if (!hasBackend()) return { data: SAMPLE_NOTCH_STATUS, live: false };
  return { data: await call<NotchStatus>("notch_status"), live: true };
}

/**
 * Switch the notch's size. `contentHeight` is the measured content height in
 * logical px; leave it out (or pass 0) to keep the last one the backend has,
 * as when collapsing on Esc.
 */
export async function notchSetMode(mode: NotchMode, contentHeight = 0): Promise<NotchStatus> {
  if (!hasBackend()) return { ...SAMPLE_NOTCH_STATUS, mode };
  return call<NotchStatus>("notch_set_mode", { mode, contentHeight });
}

/** Start dragging the grip. The size stays frozen until `notchDragEnd`. */
export async function notchDragStart(): Promise<void> {
  if (!hasBackend()) return;
  await call<void>("notch_drag_start");
}

/** Follow the cursor, vertically. Resolves to the offset reached (0..1). */
export async function notchDragMove(): Promise<number> {
  if (!hasBackend()) return 0.5;
  return call<number>("notch_drag_move");
}

/** End the drag; the backend saves the position once. */
export async function notchDragEnd(): Promise<NotchStatus> {
  if (!hasBackend()) return SAMPLE_NOTCH_STATUS;
  return call<NotchStatus>("notch_drag_end");
}

/** One keyboard step on the grip. Resolves to the offset reached (0..1). */
export async function notchNudge(step: NudgeStep): Promise<number> {
  if (!hasBackend()) return 0.5;
  return call<number>("notch_nudge", { step });
}

/** Save the position a nudge left unsaved. */
export async function notchCommitOffset(): Promise<NotchStatus> {
  if (!hasBackend()) return SAMPLE_NOTCH_STATUS;
  return call<NotchStatus>("notch_commit_offset");
}

/** The id of the latest menu this page asked for. */
let lastMenuRequest = 0;

/** The header that carries a menu request's id (`MENU_REQUEST_HEADER` in notch.rs). */
export const NOTCH_MENU_REQUEST_HEADER = "x-notch-menu-request";

/**
 * Open the native notch menu at a point in the notch window (logical px), or
 * at the cursor when no point is given. The backend emits `notch://menu-closed`
 * once the menu is gone.
 *
 * Each call is numbered, in a header so the arguments stay as they were, and
 * the backend sends the number back with the event: [`onNotchMenuClosed`] then
 * ignores the end of any menu but the latest. A backend that does not read the
 * header sends an untagged event, which counts as the end of the current menu.
 */
export async function notchShowMenu(x?: number, y?: number): Promise<void> {
  if (!hasBackend()) return;
  lastMenuRequest += 1;
  const headers = { [NOTCH_MENU_REQUEST_HEADER]: String(lastMenuRequest) };
  await call<void>("notch_show_menu", { x, y }, headers);
}

/**
 * Tell the backend the notch's interactive UI has mounted. Until it hears
 * this, the backend keeps the tray icon: a transparent window that never drew
 * anything must not be the only way into the app. The notch calls it once
 * when it mounts and then every 10 s while it stays mounted (the heartbeat):
 * the backend keeps the tray icon hidden only while these keep coming. A
 * no-op without a backend.
 */
export async function notchReady(): Promise<void> {
  if (!hasBackend()) return;
  await call<void>("notch_ready");
}

/** Show the main window, on a given screen if asked. */
export async function openMain(view?: MainView): Promise<void> {
  if (!hasBackend()) return;
  await call<void>("open_main", { view });
}

/** Quit the app. */
export async function quitApp(): Promise<void> {
  if (!hasBackend()) return;
  await call<void>("quit_app");
}

// ─── about ───────────────────────────────────────────────────────────────

/** Resolved once per session: the version cannot change while the app runs. */
let versionPromise: Promise<string | null> | null = null;

/**
 * The version the bundler stamped into this build, from Tauri's own
 * `getVersion()` — never a compiled-in number that can drift from what
 * shipped. `null` with no backend or on failure; callers must render a
 * placeholder rather than invent one.
 */
export function appVersion(): Promise<string | null> {
  versionPromise ??= (async () => {
    if (!hasBackend()) return null;
    try {
      // Lazy, like `call` above, so a plain-browser session never loads it.
      const { getVersion } = await import("@tauri-apps/api/app");
      return await getVersion();
    } catch {
      return null;
    }
  })();
  return versionPromise;
}

/**
 * Absolute paths to this app's vault, settings/history dir and log file. A
 * reader, so it degrades to `null` with no backend rather than throwing.
 */
export async function dataLocations(): Promise<Sourced<DataLocations | null>> {
  if (!hasBackend()) return { data: null, live: false };
  return { data: await call<DataLocations>("data_locations"), live: true };
}

/**
 * Where the `claude` binary this app would launch was resolved from — a
 * reader, so it degrades to `null` with no backend rather than throwing.
 * Set the override via `updateSettings({ claudeBinaryPath })` instead.
 */
export async function claudeBinaryStatus(): Promise<Sourced<ClaudeBinaryStatus | null>> {
  if (!hasBackend()) return { data: null, live: false };
  return { data: await call<ClaudeBinaryStatus>("claude_binary_status"), live: true };
}

/**
 * What the "skip Claude Code's account prompt" setting looks like right now.
 * Like [`claudeBinaryStatus`] a read-only status, so it degrades to `null`
 * with no backend. Change the setting itself with
 * `updateSettings({ skipAccountDialog })`; the result follows by event (see
 * [`onAccountDialogStatus`]), because writing the file takes a moment.
 */
export async function accountDialogStatus(): Promise<Sourced<AccountDialogStatus | null>> {
  if (!hasBackend()) return { data: null, live: false };
  return { data: await call<AccountDialogStatus>("account_dialog_status"), live: true };
}

/**
 * Subscribes to `account-dialog-status`: sent whenever the result changes
 * (start-up, a save of the setting, a retry, the Claude Code version arriving).
 * Subscribe before the first [`accountDialogStatus`] read. No-op without a
 * backend.
 */
export async function onAccountDialogStatus(
  handler: (status: AccountDialogStatus) => void,
): Promise<Unlisten> {
  if (!hasBackend()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<AccountDialogStatus>("account-dialog-status", (event) => handler(event.payload));
}

/**
 * Try again to make Claude Code's settings.json match the saved setting: the
 * "Retry" next to a removal that could not finish.
 */
export async function retryAccountDialog(): Promise<AccountDialogStatus> {
  return call<AccountDialogStatus>("retry_account_dialog");
}

/**
 * Open a URL in the user's real browser. Never a plain `<a href>`: in the
 * desktop app that navigates the webview itself and replaces the UI.
 */
export async function openExternal(url: string): Promise<void> {
  if (!hasBackend()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch (raw) {
    throw toIpcError(raw);
  }
}
