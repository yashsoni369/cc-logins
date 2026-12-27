/** Everything the notch and the tray panel read, worked out once per window. */

import { useMemo } from "react";

import { accountFace, type DisplayMode, type Face } from "@/lib/notchFace";
import { useAccountHistory } from "@/lib/notchForecast";
import { useNow, type ClockFormat } from "@/lib/time";
import { useForecast } from "@/lib/useForecast";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseSnapshotResult } from "@/lib/useSnapshot";
import { DEFAULT_SETTINGS, IpcError } from "@/lib/api";
import { useCurrentLogin } from "@/lib/useCurrentLogin";
import type { Account, DaemonPhase, Sample } from "@/types";

export interface NotchData {
  accounts: Account[];
  active: Account | null;
  /** The active account's reading. */
  face: Face | null;
  /** The active account's stored readings, for the chart and the forecast. */
  samples: Sample[];
  /** Recent readings of any account, for the pace. */
  samplesOf: (account: Account) => Sample[];
  /** When auto-switch leaves the account in use, or null when it does not. */
  switchAt: number | null;
  /** Where automatic switching goes next, if anywhere. */
  next: Account | null;
  phase: DaemonPhase | undefined;
  /** Automatic switching is on, as the backend reports it. */
  auto: boolean;
  /** Percent left at which it switches. */
  floor: number;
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
  const face = useMemo(() => (active ? accountFace(active, countFable) : null), [active, countFable]);
  const samples = useAccountHistory(active, face, snap.snapshot);
  const { next, switchAt, samplesOf } = useForecast(accounts, settings ?? DEFAULT_SETTINGS, phase, useNow(), snap.snapshot);

  const login = useCurrentLogin(snap.snapshot);
  const notConfigured = snap.error instanceof IpcError && snap.error.isNotConfigured;
  const loading = forceLoading || (snap.loading && !snap.snapshot);
  const empty = notConfigured || (snap.snapshot !== null && accounts.length === 0);
  return {
    accounts,
    active,
    face,
    samples,
    samplesOf,
    switchAt,
    next,
    phase,
    auto: phase ? phase.kind !== "disabled" : (settings?.autoSwitchEnabled ?? false),
    floor: 100 - (settings?.threshold ?? 90),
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
