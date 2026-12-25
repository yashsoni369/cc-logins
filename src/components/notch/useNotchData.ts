/** Everything the notch and the tray panel read, worked out once per window. */

import { useMemo } from "react";

import { predictTarget } from "@/lib/coverage";
import { accountFace, type DisplayMode, type Face } from "@/lib/notchFace";
import { useAccountHistory } from "@/lib/notchForecast";
import type { ClockFormat } from "@/lib/time";
import type { UseSettingsResult } from "@/lib/useSettings";
import type { UseSnapshotResult } from "@/lib/useSnapshot";
import { IpcError } from "@/lib/api";
import type { Account, DaemonPhase, Sample } from "@/types";

export interface NotchData {
  accounts: Account[];
  active: Account | null;
  /** The active account's reading. */
  face: Face | null;
  /** The active account's stored readings, for the chart and the forecast. */
  samples: Sample[];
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
  const strategy = settings?.strategy ?? "most-headroom";
  const face = useMemo(() => (active ? accountFace(active, countFable) : null), [active, countFable]);
  const samples = useAccountHistory(active, face, snap.snapshot);
  const predicted = useMemo(() => predictTarget(accounts, strategy, Date.now()), [accounts, strategy]);
  const next = phase?.kind === "warning" ? (accounts.find((account) => account.number === phase.to) ?? null) : predicted;

  const notConfigured = snap.error instanceof IpcError && snap.error.isNotConfigured;
  const loading = forceLoading || (snap.loading && !snap.snapshot);
  const empty = notConfigured || (snap.snapshot !== null && accounts.length === 0);
  return {
    accounts,
    active,
    face,
    samples,
    next,
    phase,
    auto: phase ? phase.kind !== "disabled" : (settings?.autoSwitchEnabled ?? false),
    floor: 100 - (settings?.threshold ?? 90),
    graceSeconds: settings?.graceSeconds ?? 60,
    mode: settings?.displayMode ?? "used",
    countFable,
    clock: settings?.clockFormat ?? "system",
    state: loading ? "loading" : empty ? "empty" : snap.snapshot ? "ready" : "failed",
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
