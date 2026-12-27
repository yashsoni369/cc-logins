/**
 * An account's limits as plain lines, the one way they are shown outside the
 * graphs: "5h  11%  resets 4:30 PM". Only the limits the account has, always
 * in the same order: 5h, 7d, then Fable.
 */

import type { DisplayMode } from "@/lib/displayMode";
import { planLimits, toneOf, type PlanLimit } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { resetsText, shownPct } from "@/lib/words";
import type { Account } from "@/types";

/** What stands behind the number: when it resets, or why there is no time. */
export function limitNote(limit: PlanLimit, account: Account, clock: ClockFormat, now: number): string {
  if (limit.used === null) return account.checksRefused ? "Claude is limiting checks" : "no number yet";
  const resets = resetsText(limit.resetsAt, clock, now);
  if (resets) return resets;
  const window = limit.kind === "fiveHour" ? account.usage?.fiveHour : limit.kind === "week" ? account.usage?.sevenDay : undefined;
  if (limit.resetsAt) return "resets any minute";
  if (window?.clock) return `resets ${window.clock}`;
  if (window?.countdown) return `resets in ${window.countdown}`;
  return limit.used === 0 ? "starts when you use it" : "";
}

export default function LimitLines({ account, mode, clock, now, old = false }: {
  account: Account;
  mode: DisplayMode;
  clock: ClockFormat;
  now: number;
  /** The last numbers seen; nothing can be promised about their reset. */
  old?: boolean;
}) {
  return (
    <span className={`lls${old ? " old" : ""}`}>
      {planLimits(account).map((limit) => (
        <span className="ll" key={limit.id}>
          <span className="ll-name" title={limit.name}>{limit.name}</span>{" "}
          <b className={limit.used === null ? undefined : toneOf(shownPct(limit.used, "left"))}>
            {limit.used === null ? "–" : `${shownPct(limit.used, mode)}%`}
            {limit.used !== null && <span className="ll-word"> {mode}</span>}
          </b>{" "}
          <span className="ll-note">{old ? "" : limitNote(limit, account, clock, now)}</span>
        </span>
      ))}
    </span>
  );
}
