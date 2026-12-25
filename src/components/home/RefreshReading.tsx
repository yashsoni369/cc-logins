import { useEffect, useState } from "react";

import { hasBackend, IpcError, refreshSnapshot } from "@/lib/api";
import { ago, ageSeconds } from "@/lib/words";
import type { Account } from "@/types";
import Icon from "../Icon";
import { useToast } from "../ui/ToastRegion";

/** How old the numbers are, and a way to read them again. */
export default function RefreshReading({ account, now }: { account: Account | null; now: number }) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [until, setUntil] = useState(0);
  const [tick, setTick] = useState(() => Date.now());

  useEffect(() => {
    if (until <= Date.now()) return;
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [until, tick >= until]);

  const wait = Math.max(0, Math.ceil((until - tick) / 1000));
  const age = ageSeconds(account?.usageFetchedAt, now) ?? account?.usageAgeSeconds ?? null;

  const refresh = async () => {
    setPending(true);
    try {
      const result = await refreshSnapshot();
      setTick(Date.now());
      setUntil(Date.now() + result.retryAfterSeconds * 1000);
      if (!result.refreshed) toast.show({ message: "These were checked a moment ago, so they are still the latest." });
    } catch (err) {
      toast.show({
        message:
          err instanceof IpcError && err.isBusy
            ? "Another app is using your accounts right now. Try again in a moment."
            : err instanceof Error
              ? err.message
              : "Couldn't check right now.",
      });
    } finally {
      setPending(false);
    }
  };

  const label = pending ? "Checking" : age === null ? "Check now" : ago(age);
  return (
    <button
      type="button"
      className="btn q s"
      disabled={!hasBackend() || pending || wait > 0}
      onClick={() => void refresh()}
      aria-label={pending ? "Checking" : `Check the numbers again. Last checked: ${label}`}
      title={wait > 0 ? `You can check again in ${wait} seconds` : "Check the numbers again"}
    >
      <Icon name="refresh" className={pending ? "spin" : undefined} />
      {label}
    </button>
  );
}
