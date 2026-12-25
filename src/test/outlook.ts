import type { Outlook } from "@/lib/useForecast";

/** A look ahead with nothing recorded yet. */
export function emptyOutlook(over: Partial<Outlook> = {}): Outlook {
  const none = { segments: [] } as unknown as Outlook["forecast"];
  return { ready: false, forecast: none, forecastWith: () => none, next: null, switchAt: null, samplesOf: () => [], ...over };
}
