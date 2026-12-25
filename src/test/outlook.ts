import type { Outlook } from "@/lib/useForecast";

/** A look ahead with nothing recorded yet. */
export function emptyOutlook(over: Partial<Outlook> = {}): Outlook {
  const none: Outlook["forecast"] = { segments: [], gapAt: null, unsure: null, average: false };
  return { ready: false, forecast: none, forecastWith: () => none, next: null, switchAt: null, samplesOf: () => [], ...over };
}
