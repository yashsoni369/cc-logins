/**
 * Account and usage shapes.
 *
 * These mirror the snapshot contract (schemaVersion 1) field for field. The
 * Rust side serialises into exactly these shapes.
 *
 * Rule inherited from that contract: ignore unknown fields rather than
 * rejecting them, so a newer producer does not break an older consumer.
 */

/** One rate-limit window. */
export interface UsageWindow {
  /** Utilisation, 0..100. Not headroom. */
  pct: number;
  /** ISO-8601 instant the window resets, when the API supplied one. */
  resetsAt?: string;
  /** Human countdown, e.g. "4h 21m". Recomputed at render time, never trusted from cache. */
  countdown?: string;
  /** Absolute clock, e.g. "04:49" same-day or "Aug 1 01:29". */
  clock?: string;
}

/** The seven-day window additionally carries pace projection. */
export interface SevenDayWindow extends UsageWindow {
  /** Where utilisation *should* be at this point in the window. */
  expectedPct?: number;
  /** True when burning faster than the window can sustain. */
  aheadOfPace?: boolean;
  /** ISO instant the quota is projected to run out, at the current rate. */
  projectedExhaustionAt?: string;
  /** False means the projection says you run out before the window resets. */
  willLastToReset?: boolean;
}

/** A per-model weekly limit, e.g. `{ name: "Fable", pct: 25 }`. */
export interface ScopedWindow extends SevenDayWindow {
  /** Model display name as reported by the usage API. */
  name: string;
}

/**
 * A pay-per-use spend cap, as enterprise accounts report it.
 *
 * Money rather than requests, and a monthly cycle rather than hours — but it
 * gates the account just as firmly, and on an enterprise account it is the
 * *only* limit: those report `fiveHour: null`, `sevenDay: null` and no scoped
 * windows at all. Shaped like a `UsageWindow` on purpose so it can join the
 * binding windows without a special case at every call site.
 */
export interface SpendWindow extends UsageWindow {
  /** Major currency units already spent, e.g. 3.08. */
  used: number;
  /** The cap they count against, e.g. 200. */
  limit: number;
  /** ISO-4217 code, e.g. "USD". */
  currency: string;
  /** The API's own severity word, when it supplied one. */
  severity?: string;
}

/** Dollars spent on an account with no limit. Never a percentage. */
export interface OpenSpend {
  /** Major currency units spent this month, e.g. 3.08. */
  used: number;
  currency: string;
  resetsAt?: string;
}

export interface Usage {
  fiveHour?: UsageWindow;
  sevenDay?: SevenDayWindow;
  /** Per-model weekly limits. Absent on older responses. */
  scoped?: ScopedWindow[];
  /** Present on enterprise accounts, which have no rate-limit windows at all. */
  spend?: SpendWindow;
  /** Spend with no limit set. Present instead of `spend`, never beside it. */
  openSpend?: OpenSpend;
  /** Windows the account has but the server sent no number for. Show a dash, never 0. */
  unread?: Array<"fiveHour" | "sevenDay">;
}

/**
 * Why an account cannot currently be used or measured.
 *
 * Deliberately an OPEN union. The variant set is whatever the upstream CLI
 * emits, which we do not control — a live differential run caught it emitting
 * `"unavailable"`, a status that appears only during a transient usage-fetch
 * failure and so was absent from every captured fixture. The Rust side
 * degrades an unrecognised status to `"unknown"` rather than failing to parse
 * the account; the `(string & {})` arm keeps this side honest about that while
 * preserving autocomplete on the known variants.
 */
export type UsageStatus =
  | "ok"
  /** Live OAuth bytes were positively attributed to a different account. */
  | "foreigncredential"
  /** The server proved the refresh-token lineage is dead; re-login required. */
  | "reloginrequired"
  /** Legacy producer spelling, accepted for compatibility only. */
  | "expired"
  /** Usage could not be read this cycle; last-known values are shown. */
  | "stale"
  /** Held out of auto-rotation by the user. */
  | "disabled"
  /** Usage could not be retrieved right now. Transient. */
  | "unavailable"
  /** The CLI reported an error state for this account. */
  | "error"
  /** A Console API key: billed per request, so there is no quota to read. */
  | "payAsYouGo"
  /** No usage has ever been read, or a status this build does not know. */
  | "unknown"
  // eslint-disable-next-line @typescript-eslint/ban-types
  | (string & {});

export interface Account {
  /** Slot number. Stable, user-reorderable. */
  number: number;
  email: string;
  /** Short user-set name, preferred over email everywhere in the UI. */
  alias?: string;
  organizationName?: string;
  organizationUuid?: string;
  isOrganization?: boolean;
  /** True for the one account whose credentials are currently live. */
  active: boolean;
  usageStatus: UsageStatus;
  usage?: Usage;
  /** ISO instant the usage was measured. */
  usageFetchedAt?: string;
  /** Age of the measurement. Drives the staleness badge. */
  usageAgeSeconds?: number;
  /** Claude refused the last usage check; the login is fine. */
  checksRefused?: boolean;
  /** What the account bills against. Absent from older backends: a subscription. */
  kind?: AccountKind;
  /** Dollar figures, on API-key accounts only. */
  billing?: Billing;
  /** ISO instant the sign-in itself ends. Absent means unknown, never "expired". */
  loginExpiresAt?: string;
  /** The account's colour, 1..5, when the user picked one. See `accountColour`. */
  colour?: number;
}

/** A Claude subscription (quota windows) or a Console API key (pay as you go). */
export type AccountKind = "subscription" | "apiKey";

export interface DailySpend {
  /** UTC day, `YYYY-MM-DD`. */
  day: string;
  usd: number;
}

export interface ModelSpend {
  model: string;
  usd: number;
}

/** What an API-key account has spent, and against what. Mirrors `model::Billing`. */
export interface Billing {
  /** `adminApi`: the organisation's cost report, exact. `estimate`: local Claude Code logs. */
  source?: "adminApi" | "estimate";
  monthToDateUsd: number;
  todayUsd: number;
  last7dUsd: number;
  /** The last 31 UTC days, oldest first. */
  daily: DailySpend[];
  /** This month, largest first. */
  byModel: ModelSpend[];
  /** 00:00 UTC on the first of next month. */
  resetsAt: string;
  fetchedAt?: string;
  error?: string;
  hasAdminKey: boolean;
  adminKeyHint?: string;
  monthlyLimitUsd?: number;
  prepaidBalanceUsd?: number;
  balanceSetAt?: string;
  balanceLeftUsd?: number;
  /** For an estimate: when this account was first seen in use here. */
  estimatedSince?: string;
}

/** A distinct credential store — native Windows, a WSL distro, or a profile dir. */
export interface Environment {
  id: string;
  /** Display name, e.g. "Windows" or "WSL · Ubuntu". */
  label: string;
  /** The config path this realm resolves to. */
  path: string;
  kind: "native" | "wsl" | "profile";
  /**
   * `live` — readable now.
   * `asleep` — a stopped WSL distro. Reading it would boot the VM, so it is
   *   never polled; values are last-known and waking is an explicit action.
   * `ignored` — no Claude Code install found here.
   */
  status: "live" | "asleep" | "ignored";
  accounts: Account[];
  /** For an asleep realm, how old the last-known reading is. */
  lastSeenSeconds?: number;
  /**
   * Whether Claude Code credentials were found in this realm, independent of
   * `accounts` (which isn't populated for every environment kind yet).
   * `undefined` means "not determined" — e.g. never probed, or probing would
   * have required touching a stopped WSL distro's filesystem, which never
   * happens outside an explicit user-initiated wake. Distinct from `false`,
   * which means the probe ran and found nothing.
   */
  hasCredentials?: boolean;
}

export interface Snapshot {
  schemaVersion: 1;
  activeAccountNumber?: number;
  environments: Environment[];
}

// ── derived helpers ──────────────────────────────────────────────────────────

let countFable = false;

/** The "I mostly use Fable" setting, kept in step by `useSettings`. Off until the settings are read. */
export function setCountFable(on: boolean): void {
  countFable = on;
}

/** Per-model windows that count as a limit. Mirrors `Usage::limiting_scoped`. */
function limitingScoped(u: Usage): ScopedWindow[] {
  return (u.scoped ?? []).filter((s) => countFable || !s.name.toLowerCase().includes("fable"));
}

/** The money cap, only when there are no plan limits. Mirrors `Usage::limiting_spend`. */
function limitingSpend(u: Usage): SpendWindow | undefined {
  return u.fiveHour || u.sevenDay || u.unread?.length ? undefined : u.spend;
}

/** Every window that gates this account, as `[label, pct]`. */
export function bindingWindows(u: Usage | undefined): Array<[string, number]> {
  if (!u) return [];
  const out: Array<[string, number]> = [];
  if (u.fiveHour) out.push(["5h", u.fiveHour.pct]);
  if (u.sevenDay) out.push(["7d", u.sevenDay.pct]);
  for (const s of limitingScoped(u)) out.push([s.name, s.pct]);
  // Mirrors Account::binding_windows in src-tauri/src/model.rs. An enterprise
  // account has nothing else, so omitting it made the account unmeasurable
  // rather than simply limited by something different.
  const spend = limitingSpend(u);
  if (spend) out.push(["spend", spend.pct]);
  return out;
}

/**
 * The window that gates this account — the highest-utilised of them.
 *
 * Anything showing a percentage *and* a reset must read both from here. Taking
 * the percentage from the binding window and the reset from `fiveHour` would
 * pair a number with the wrong clock, which is worse than showing neither.
 */
export function bindingWindow(u: Usage | undefined): UsageWindow | null {
  if (!u) return null;
  const windows: UsageWindow[] = [];
  if (u.fiveHour) windows.push(u.fiveHour);
  if (u.sevenDay) windows.push(u.sevenDay);
  windows.push(...limitingScoped(u));
  const spend = limitingSpend(u);
  if (spend) windows.push(spend);

  let binding: UsageWindow | null = null;
  for (const candidate of windows) if (!binding || candidate.pct > binding.pct) binding = candidate;
  return binding;
}

/**
 * Utilisation of the binding window — the highest of them. This is the number
 * the tray shows. Returns null when usage is unknown, which callers must treat
 * as "never auto-skip", never as zero.
 */
export function bindingUtilisation(u: Usage | undefined): number | null {
  return bindingWindow(u)?.pct ?? null;
}

/** A Console API key account, billed per request from API credits. */
export function isApiAccount(account: Pick<Account, "kind">): boolean {
  return account.kind === "apiKey";
}

/** "$14.41". */
export function formatUsd(value: number): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(value);
}

/**
 * How much of a known money limit is used, 0..100: the monthly limit, or the
 * prepaid balance, whichever is further along. `null` when neither is set.
 * Mirrors `Account::credit_utilisation`.
 */
export function creditUtilisation(account: Account): number | null {
  const b = account.billing;
  if (!b) return null;
  const pcts: number[] = [];
  if (b.monthlyLimitUsd != null && b.monthlyLimitUsd > 0) pcts.push((b.monthToDateUsd / b.monthlyLimitUsd) * 100);
  if (b.prepaidBalanceUsd != null && b.prepaidBalanceUsd > 0 && b.balanceLeftUsd != null) {
    pcts.push(((b.prepaidBalanceUsd - b.balanceLeftUsd) / b.prepaidBalanceUsd) * 100);
  }
  return pcts.length ? Math.min(100, Math.max(0, ...pcts)) : null;
}

/** How full the account is, 0..100: its money limit for an API key, its binding window otherwise. */
export function accountUtilisation(account: Account): number | null {
  return isApiAccount(account) ? creditUtilisation(account) : bindingUtilisation(account.usage);
}

/** Whether a known money limit is used up. Mirrors `Account::is_out_of_credit`. */
export function isOutOfCredit(account: Account): boolean {
  const b = account.billing;
  if (!b) return false;
  const overLimit = b.monthlyLimitUsd != null && b.monthToDateUsd >= b.monthlyLimitUsd;
  const noBalance = b.balanceLeftUsd != null && b.balanceLeftUsd <= 0;
  return overLimit || noBalance;
}

/** "≈ $14.41 of $50.00 this month · $185.59 left", the one-line money summary. */
export function apiSpendLine(billing: Billing | undefined): string {
  if (!billing) return "pay as you go";
  const approx = billing.source === "estimate" ? "≈ " : "";
  const spent = formatUsd(billing.monthToDateUsd);
  const month =
    billing.monthlyLimitUsd != null
      ? `${approx}${spent} of ${formatUsd(billing.monthlyLimitUsd)} this month`
      : `${approx}${spent} this month`;
  return billing.balanceLeftUsd != null ? `${month} · ${formatUsd(billing.balanceLeftUsd)} left` : month;
}

/** "$14.41/mo", for narrow cells. */
export function apiSpendShort(billing: Billing | undefined): string {
  return billing ? `${formatUsd(billing.monthToDateUsd)}/mo` : "API";
}

/** "$14" or "$1K", for a ring that has no percentage to show. */
export function ringUsd(value: number, currency = "USD"): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    notation: "compact",
    maximumFractionDigits: 0,
  }).format(value);
}

/** Remaining percentage before the account hits a limit. */
export function headroom(u: Usage | undefined): number | null {
  const b = bindingUtilisation(u);
  return b === null ? null : 100 - b;
}

/**
 * Headroom from the rate-limit windows alone, ignoring any spend cap.
 *
 * The pooled runway projects *hours*, from a burn measured over the last few
 * of them. A monthly spend cap sits on a different clock entirely: 98% of a
 * $200 budget remaining, divided by a rate derived from five-hour windows,
 * reports a runway of weeks and drowns out every account that could actually
 * strand you this afternoon. The cap still gates the account — see
 * bindingWindows — it just has no business in an hourly projection.
 */
export function windowHeadroom(u: Usage | undefined): number | null {
  if (!u) return null;
  const pcts: number[] = [];
  if (u.fiveHour) pcts.push(u.fiveHour.pct);
  if (u.sevenDay) pcts.push(u.sevenDay.pct);
  for (const s of limitingScoped(u)) pcts.push(s.pct);
  return pcts.length ? 100 - Math.max(...pcts) : null;
}

/**
 * True when the account is gated by a spend cap and nothing else.
 *
 * Not "has a spend cap": a consumer plan with pay-as-you-go overage reports
 * one too, alongside its rate-limit windows. What marks an enterprise
 * pay-per-use account is the absence of those windows — confirmed against a
 * live response, which returned `five_hour: null`, `seven_day: null` and
 * `limits: []`.
 */
export function isEnterprise(usage: Usage | undefined): boolean {
  if (!usage?.spend) return false;
  return !usage.fiveHour && !usage.sevenDay && !usage.unread?.length && (usage.scoped?.length ?? 0) === 0;
}

/** "$3.08 of $200.00" — the cap in the words the web UI uses. */
export function formatSpend(spend: SpendWindow): string {
  const money = (v: number) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency: spend.currency || "USD" }).format(v);
  return `${money(spend.used)} of ${money(spend.limit)}`;
}

export type QuotaState = "ok" | "caution" | "danger";

/** Thresholds match the auto-switch defaults and the tray rasteriser. */
export function quotaState(pct: number | null | undefined): QuotaState {
  if (pct == null) return "ok";
  if (pct >= 90) return "danger";
  if (pct >= 75) return "caution";
  return "ok";
}

export type PaceState = "ok" | "caution" | "danger";

/**
 * Ratio of actual to expected 7-day utilisation ("1.1×"), or null when the
 * window is missing an expectation to compare against.
 */
export function paceRatio(sevenDay: SevenDayWindow | undefined): number | null {
  if (!sevenDay || sevenDay.expectedPct == null || sevenDay.expectedPct === 0) return null;
  return sevenDay.pct / sevenDay.expectedPct;
}

/**
 * Colour state for the pace column. The usage API's `aheadOfPace` and
 * `willLastToReset` are authoritative — they come from the server, not our
 * arithmetic — so they drive the colour whenever present. The derived ratio
 * is only used to grade severity when no flag is available at all; a
 * disagreement between our ratio and the server's flag must never win.
 */
export function paceState(sevenDay: SevenDayWindow | undefined, ratio: number | null): PaceState {
  const ahead = sevenDay?.aheadOfPace;
  if (ahead === false) return "ok";
  if (ahead === true) {
    return sevenDay?.willLastToReset === false ? "danger" : "caution";
  }
  // No authoritative flag on this window — fall back to the ratio, and only
  // colour when it is genuinely off-pace.
  if (ratio == null) return "ok";
  if (ratio >= 2.0) return "danger";
  if (ratio >= 1.5) return "caution";
  return "ok";
}

/** Format a measurement age the way the staleness badge reads it. */
export function ageLabel(seconds: number | undefined): string | null {
  if (seconds == null) return null;
  if (seconds < 30) return null; // current enough to say nothing
  if (seconds < 90) return "1m old";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m old`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h old`;
  return `${Math.round(seconds / 86400)}d old`;
}

/** Mask an email for display. People screenshot this app. */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return email;
  return `${email[0]}•••${email.slice(at)}`;
}

/** Preferred display name: alias, else the masked email's local part. */
export function displayName(a: Account): string {
  return a.alias?.trim() || maskEmail(a.email);
}

/**
 * Stable identity for history rows, mirroring `Account::stable_key()` in
 * `src-tauri/src/model.rs` byte-for-byte: the org UUID when present and
 * non-blank, otherwise `email:{sha256hex}` of the trimmed, lowercased email.
 *
 * Must stay identical to the Rust side or this app would ask the backend for
 * a different account's history than the one on screen. Async because the
 * only standards-based SHA-256 in a browser/webview is `crypto.subtle`,
 * which is Promise-based; there is no synchronous alternative worth adding a
 * dependency for.
 */
export async function stableKey(account: Account): Promise<string> {
  const uuid = account.organizationUuid?.trim();
  if (uuid) return `org:${uuid}`;

  const normalized = account.email.trim().toLowerCase();
  const bytes = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `email:${hex}`;
}

// ── settings ──────────────────────────────────────────────────────────────

/** Mirrors `src-tauri/src/settings.rs::Settings`, serde camelCase. */
export interface Settings {
  autoSwitchEnabled: boolean;
  /** Persisted daemon pause deadline, or null when automatic switching is live. */
  autoSwitchPausedUntil: string | null;
  /** 50..99, clamped by the backend on save. */
  threshold: number;
  /** 0..86400 seconds, clamped by the backend on save. */
  cooldownSeconds: number;
  /** 0..50, clamped by the backend on save. */
  hysteresisPct: number;
  /** 1..20, clamped by the backend on save. */
  unhealthyTicks: number;
  strategy: "most-headroom" | "next-available" | "consume-first";
  /** 0..3600 seconds, clamped by the backend on save. */
  graceSeconds: number;
  notifyOnSwitch: boolean;
  notifyOnExhausted: boolean;
  notifyOnExpiry: boolean;
  startAtLogin: boolean;
  /**
   * Whether the app may ask GitHub for a newer release on its own. On by
   * default. The only setting that permits an outbound request to anything
   * other than Anthropic; the manual check in About works regardless.
   */
  autoCheckUpdates: boolean;
  /** 1..3650 days, clamped by the backend on save. */
  historyRetentionDays: number;
  /**
   * Appearance. Default `"system"` — see `src/lib/useTheme.ts` for how this
   * maps onto `data-theme` on `document.documentElement`.
   */
  theme: "system" | "day" | "night";
  /**
   * How times of day are written. Default `"system"` — see `src/lib/time.ts`
   * for how this maps onto `Intl`'s `hour12`, with `"system"` leaving the
   * locale in charge.
   */
  clockFormat: "system" | "12h" | "24h";
  /**
   * Explicit path to the claude executable, or null for auto-detect.
   * Trimmed by the backend; empty commits as null.
   */
  claudeBinaryPath: string | null;
  /**
   * Whether meters read as utilisation ("used") or what remains ("left").
   * Display only: quota state and its colour always follow utilisation, so
   * flipping this can never make a nearly-full account look calm. Optional
   * because a pre-0.3 backend does not send it.
   */
  displayMode?: "used" | "left";
  /**
   * Whether the screen-edge notch is shown. On by default, also for a file
   * written by 0.3.0. Mirrors `Settings::notch_enabled`.
   */
  notchEnabled: boolean;
  /**
   * Where the notch sits along the right edge, as a fraction of its travel
   * range: 0 is the top, 1 the bottom, `null` is centred. Written by the
   * notch's own drag grip, not by a settings control.
   */
  notchOffset: number | null;
  /**
   * Keep Claude Code from stopping running sessions with its "session belongs
   * to another account" prompt, by setting one key in its settings.json. On by
   * default. Optional because an older backend does not send it: the UI treats
   * a missing value as on. Mirrors `Settings::skip_account_dialog`.
   */
  skipAccountDialog?: boolean;
  /** "I mostly use Fable": count the Fable weekly limit when switching. Default off. */
  countFable?: boolean;
}

export interface SettingsSnapshot {
  revision: number;
  settings: Settings;
}

export type SettingsPatch = Partial<Settings>;

export type DegradedReason = "usageUnknown" | "fetchFailed";

export type DaemonPhase =
  | { kind: "disabled" }
  | { kind: "paused"; until: string }
  | { kind: "monitoring" }
  | { kind: "cooldown"; until: string }
  | { kind: "warning"; from: number; to: number; deadline: string }
  | { kind: "switching"; from: number; to: number }
  | { kind: "exhausted"; earliestReset: string | null }
  | { kind: "degraded"; reason: DegradedReason }
  | { kind: "recoveryRequired"; detail: string };

export interface DaemonStatus {
  revision: number;
  policyRevision: number;
  phase: DaemonPhase;
  updatedAt: string;
}

// ── notch ─────────────────────────────────────────────────────────────────

/** Mirrors `src-tauri/src/notch.rs`, serde camelCase. */
export type NotchMode = "collapsed" | "peek" | "expanded";

/** Curved on macOS and Windows, a plain opaque rectangle on Linux. */
export type NotchShape = "curved" | "square";

/** Why the notch is not the surface right now. */
export type NotchReason = "disabled" | "wayland" | "noMonitor" | "showFailed" | "offscreen";

export interface NotchStatus {
  /** This session can show a notch at all (false on Wayland). */
  supported: boolean;
  /** The "Show the notch" setting is on. */
  enabled: boolean;
  /** Shown and confirmed on screen. Only then is the tray icon hidden. */
  active: boolean;
  reason: NotchReason | null;
  shape: NotchShape;
  /** Fraction of the travel range, `null` = centred. */
  offset: number | null;
  mode: NotchMode;
}

/** A keyboard step on the grip: arrows 2 %, Page keys 10 %, Home and End the ends. */
export type NudgeStep = "up" | "down" | "pageUp" | "pageDown" | "home" | "end";

/** The two screens of the main window that other windows can ask for. */
export type MainView = "home" | "settings";

// ── about ─────────────────────────────────────────────────────────────────

/**
 * Absolute paths to the files this app owns, mirroring
 * `src-tauri/src/commands.rs::DataLocations`. Always resolved by the backend
 * — never rebuilt here from platform guesses.
 */
export interface DataLocations {
  /** This app's own account vault. */
  accountVault: string;
  /** Settings file and history database. */
  dataDir: string;
  logFile: string;
}

/**
 * Where the `claude` binary this app launches was resolved from, mirroring
 * `src-tauri/src/commands.rs::claude_binary_status`. Read-only — set the
 * override via `Settings.claudeBinaryPath` instead.
 */
export interface ClaudeBinaryStatus {
  /** Whether a usable binary was found. */
  found: boolean;
  /** The resolved path, or null when nothing was found. */
  path: string | null;
  /** Where `path` came from, or null when nothing was found. */
  source: "env-override" | "setting" | "path" | "well-known" | null;
  /** User-facing sentence explaining why nothing was found, else null. */
  message: string | null;
}

/**
 * How Claude Code's settings.json came out for the "skip the account prompt"
 * setting. `pending` means no result for the current setting yet.
 */
export type AccountDialogState =
  | "pending"
  | "applied"
  | "userValue"
  | "invalid"
  | "unsupported"
  | "off"
  | "busy"
  | "error";

/** Which kind of value of their own the user has set: `"0"` (off) or anything else. */
export type AccountDialogUserValue = "off" | "other";

/** The installed Claude Code, known separately from the file's result. */
export interface AccountDialogVersion {
  state: "pending" | "known" | "unknown";
  /** major.minor.patch when known. */
  value: string | null;
  /** Known to be older than the first Claude Code that understands the setting. */
  tooOld: boolean;
}

/**
 * What the Settings screen is told about the "skip the account prompt"
 * setting, mirroring `src-tauri/src/account_dialog.rs::Status`. Nothing in it
 * comes from inside the user's settings.json.
 */
export interface AccountDialogStatus {
  /** The saved setting this result is for ... */
  enabled: boolean;
  /** ... and the settings revision it was read at. */
  preferenceRevision: number;
  /** The settings.json that was looked at. */
  path: string;
  state: AccountDialogState;
  /** A fixed sentence for `busy` and `error`, else null. */
  detail: string | null;
  /** With `userValue`: what kind of value it is. */
  userValue: AccountDialogUserValue | null;
  /** The setting is off, but something this app added is still in the file. */
  removalPending: boolean;
  claudeVersion: AccountDialogVersion;
}

// ── history ───────────────────────────────────────────────────────────────

/** One model's slice of a sample. Mirrors `history.rs::ScopedSample`. */
export interface ScopedSample {
  name: string;
  pct: number;
}

/**
 * One recorded measurement, as returned by `history_samples`. Mirrors
 * `src-tauri/src/history.rs::Sample`.
 *
 * This is the resolution `DayStat` throws away. Quota is spent in 5-hour
 * windows, so a day averaged into one number hides every spike — an account
 * that idled all day and touched 100% for one window reads as calm. The
 * Dashboard's account view charts these instead.
 *
 * `fiveHourPct`/`sevenDayPct` are nullable because a window the API did not
 * report is unknown, never zero.
 */
export interface Sample {
  accountKey: string;
  /** ISO-8601 instant the measurement was taken. */
  timestamp: string;
  fiveHourPct: number | null;
  sevenDayPct: number | null;
  bindingPct: number;
  scoped: ScopedSample[];
}

/**
 * Min/max/avg/count of `bindingUtilisation()` for one account on one
 * calendar day (UTC). Mirrors `src-tauri/src/history.rs::DayStat`. A day with
 * no measurement simply has no entry — callers must not assume every day in
 * a requested range is represented.
 */
export interface DayStat {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  minPct: number;
  maxPct: number;
  avgPct: number;
  sampleCount: number;
}

/**
 * Headline figures for the History screen's stat row. Mirrors
 * `src-tauri/src/history.rs::HistorySummary`. `busiestWeekday` is `null` when
 * there is no data in the requested window — never fall back to a fabricated
 * default like "Monday".
 */
export interface HistorySummary {
  weeklyAveragePct: number;
  timesAt100Pct: number;
  busiestWeekday: string | null;
}
