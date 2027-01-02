/** An account's limits on Home, in the widget and in the tray panel: an upright bar each, with its number and when it refills. */

import type { CSSProperties } from "react";

import { ringColour } from "@/components/notch/Rings";
import type { DisplayMode } from "@/lib/displayMode";
import { planLimits, toneOf, type PlanLimit } from "@/lib/limits";
import type { ClockFormat } from "@/lib/time";
import { resetsText, shortWhen, shownPct } from "@/lib/words";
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

/** A weekly limit that just refilled is a week away: still named by its weekday. */
const WEEK_MS = 7.5 * 86_400_000;

/** The time alone, short enough for its column. The full words are in the tooltip and for screen readers. */
function shortNote(note: string, resetsAt: string | undefined, clock: ClockFormat, now: number): string {
  const ms = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (ms > now && ms - now < WEEK_MS) return shortWhen(ms, clock, now, WEEK_MS).replace(",", "");
  if (note === "starts when you use it") return "not started";
  return note === "resets any minute" ? "soon" : (/^resets\s(.*)$/.exec(note)?.[1] ?? "");
}

export default function LimitBars({ account, mode, clock, now, old = false }: {
  account: Account;
  mode: DisplayMode;
  clock: ClockFormat;
  now: number;
  /** The last numbers seen; nothing can be promised about their reset. */
  old?: boolean;
}) {
  const limits = planLimits(account);
  const unread = old ? undefined : limits.find((limit) => limit.used === null);
  return (
    <span className={`lbars${old ? " old" : ""}`}>
      {limits.map((limit, index) => {
        const left = limit.used === null ? null : shownPct(limit.used, "left");
        const pct = limit.used === null ? null : shownPct(limit.used, mode);
        const note = old ? "" : limitNote(limit, account, clock, now);
        return (
          <span className="lbar" key={limit.id} title={`${limit.name}${note ? `, ${note}` : ""}`}>
            <span className="lbar-bar" aria-hidden="true">
              {pct !== null && pct > 0 && <i style={{ height: `${pct}%`, background: ringColour(index, left) } as CSSProperties} />}
            </span>
            <span className="lbar-name">{limit.name}</span>{" "}
            <b className={toneOf(left)}>
              {pct === null ? "–" : `${pct}%`}
              {pct !== null && <span className="lbar-word"> {mode}</span>}
            </b>{" "}
            {limit.used !== null && note && <span className="lbar-word">{note}</span>}
            <span className="lbar-at" aria-hidden="true">{note && shortNote(note, limit.resetsAt, clock, now)}</span>
          </span>
        );
      })}
      {unread && <span className="lbar-why">{limitNote(unread, account, clock, now)}</span>}
    </span>
  );
}
