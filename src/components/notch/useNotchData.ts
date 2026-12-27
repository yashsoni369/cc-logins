/** Everything the notch and the tray panel read, worked out once per window. */

import { useMemo } from "react";

import type { DisplayMode } from "@/lib/notchFace";
import { useNow, type ClockFormat } from "@/lib/time";
import { useForecast } from "@/lib/useForecast";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseSnapshotResult } from "@/lib/useSnapshot";
import { DEFAULT_SETTINGS, IpcError } from "@/lib/api";
import { useCurrentLogin } from "@/lib/useCurrentLogin";
import type { Account, DaemonPhase } from "@/types";

export interface NotchData {
  accounts: Account[];
  active: Account | null;
  /** Where automatic switching goes next, if anywhere. */
  next: Account | null;
  phase: DaemonPhase | undefined;
  /** Automatic switching is on, as the backend reports it. */
  auto: boolean;
  graceSeconds: number;
  mode: DisplayMode;
  countFable: boolean;
  clock: ClockFormat;
  state: "loading" | "empty" | "failed" | "ready";
  /** The email Claude Code is signed in as, when it isn't in the list. */
  unlisted: string | null;
  /** The last read failed: what is on screen is the last good reading. */
  outdated: boolean;
  live: boolean;
}

export function useNotchData(
  snap: UseSnapshotResult,
  { settings }: UseSettingsResult,
  phase: DaemonPhase | undefined,
  forceLoading = false,
): NotchData {
  const accounts = useMemo(
    () => snap.snapshot?.environments.flatMap((environment) => environment.accounts) ?? [],
    [snap.snapshot],
  );
  const active = accounts.find((account) => account.active) ?? null;
  const countFable = settings?.countFable ?? false;
  const { next } = useForecast(accounts, settings ?? DEFAULT_SETTINGS, phase, useNow(), snap.snapshot);

  const login = useCurrentLogin(snap.snapshot);
  const notConfigured = snap.error instanceof IpcError && snap.error.isNotConfigured;
  const loading = forceLoading || (snap.loading && !snap.snapshot);
  const empty = notConfigured || (snap.snapshot !== null && accounts.length === 0);
  return {
    accounts,
    active,
    next,
    phase,
    auto: phase ? phase.kind !== "disabled" : (settings?.autoSwitchEnabled ?? false),
    graceSeconds: settings?.graceSeconds ?? 60,
    mode: settings?.displayMode ?? "used",
    countFable,
    clock: settings?.clockFormat ?? "system",
    state: loading ? "loading" : empty ? "empty" : snap.snapshot ? "ready" : "failed",
    unlisted: login && login.accountNumber === null ? login.email : null,
    outdated: snap.error !== null && !notConfigured,
    live: snap.live,
  };
}

/** Whole seconds until the planned switch, or null when none is counting down. */
export function secondsUntil(phase: DaemonPhase | undefined, now: number): number | null {
  if (phase?.kind !== "warning") return null;
  const left = Math.ceil((Date.parse(phase.deadline) - now) / 1000);
  return Number.isFinite(left) ? Math.max(0, left) : null;
}
