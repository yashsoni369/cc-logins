import { useCallback, useMemo } from "react";

import { predictTarget } from "@/lib/coverage";
import { forecast, handover, type Forecast } from "@/lib/forecast";
import { isEmpty, readingOf } from "@/lib/limits";
import { useBurnSamples } from "@/lib/useBurnSamples";
import type { Account, DaemonPhase, Sample, Settings } from "@/types";

/** How far ahead Home looks. */
export const FORECAST_HOURS = 12;

export interface Outlook {
  /** False until the recorded readings have loaded once. */
  ready: boolean;
  forecast: Forecast;
  /** The same hours as if auto-switch were on or off, for Settings and first run. */
  forecastWith: (over: Partial<Settings>) => Forecast;
  /** Who takes over next, or who is best to move to by hand. */
  next: Account | null;
  /** When auto-switch leaves the account in use, or null when it does not. */
  switchAt: number | null;
  samplesOf: (account: Account) => Sample[];
}

export function useForecast(
  accounts: Account[],
  settings: Settings,
  phase: DaemonPhase | undefined,
  now: number,
  refreshKey: unknown,
): Outlook {
  const { keyFor, burnByKey } = useBurnSamples(accounts, refreshKey);
  const samplesOf = useCallback(
    (account: Account): Sample[] => {
      const key = keyFor(account);
      return (key && burnByKey.get(key)) || [];
    },
    [keyFor, burnByKey],
  );

  const until = phase?.kind === "paused" || phase?.kind === "cooldown" ? Date.parse(phase.until) : now;
  const autoFrom = Number.isFinite(until) ? Math.max(now, until) : now;
  const forecastWith = useCallback(
    (over: Partial<Settings>) => {
      const s = { ...settings, ...over };
      return forecast({ accounts, samplesOf, now, hours: FORECAST_HOURS, auto: s.autoSwitchEnabled, autoFrom, settings: s });
    },
    [accounts, samplesOf, now, autoFrom, settings],
  );
  const current = useMemo(() => forecastWith({}), [forecastWith]);

  const next = useMemo(() => {
    const find = (n: number | null) => accounts.find((a) => a.number === n && !a.active) ?? null;
    if (phase?.kind === "warning" || phase?.kind === "switching") return find(phase.to);
    const active = accounts.find((a) => a.active);
    const ahead = settings.autoSwitchEnabled && active ? find(handover(current, active.number)?.account ?? null) : null;
    if (ahead) return ahead;
    const target = predictTarget(accounts, settings.strategy, now);
    const reading = target ? readingOf(target, settings.countFable ?? false) : null;
    // Never point at an account nothing is known about.
    return reading && reading.kind !== "none" && !isEmpty(reading) ? target : null;
  }, [accounts, current, phase, settings, now]);

  const inUse = accounts.find((a) => a.active);
  const switchAt = settings.autoSwitchEnabled && inUse ? (handover(current, inUse.number)?.from ?? null) : null;

  return { ready: accounts.length === 0 || burnByKey.size > 0, forecast: current, forecastWith, next, switchAt, samplesOf };
}
