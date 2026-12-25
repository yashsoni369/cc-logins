import { useEffect, useState } from "react";

import { historySamples, historySeries } from "@/lib/api";
import { stableKey, type Account, type DayStat, type Sample } from "@/types";

export interface AccountHistory {
  samples: Sample[];
  daily: DayStat[];
}

const EMPTY: AccountHistory = { samples: [], daily: [] };

/** One account's recorded readings, re-read with each new reading. Empty while loading or unreadable. */
export function useAccountHistory(account: Account, hours: number, withDays: boolean): AccountHistory {
  const [history, setHistory] = useState<AccountHistory & { of: number }>({ ...EMPTY, of: account.number });
  const { number, email, organizationUuid, usageFetchedAt } = account;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const key = await stableKey(account);
      const [samples, daily] = await Promise.all([
        historySamples(key, hours).then((r) => r.data).catch(() => []),
        withDays ? historySeries(key, 31).then((r) => r.data).catch(() => []) : [],
      ]);
      if (!cancelled) setHistory({ samples, daily, of: number });
    })();
    return () => {
      cancelled = true;
    };
    // Keyed on identity: the account object is rebuilt on every snapshot.
  }, [number, email, organizationUuid, usageFetchedAt, hours, withDays]);

  // Never one account's line under another's name.
  return history.of === number ? history : EMPTY;
}
