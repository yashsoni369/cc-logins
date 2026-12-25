/** Whether the week is being used faster than it lasts: a small meter with a tick where an even pace would be. */

import { accountColour } from "@/lib/accountColour";
import { weeklyPaceMark } from "@/lib/coverage";
import { shown, toneFor, type DisplayMode, type Face } from "@/lib/notchFace";
import type { Account } from "@/types";

/** Draws nothing when the week or its pace is unknown. */
export default function WeekPace({ account, face, mode, now }: { account: Account; face: Face; mode: DisplayMode; now: number }) {
  const left = face.limits.find((limit) => limit.key === "sevenDay")?.left ?? null;
  const pace = weeklyPaceMark(account.usage, now);
  if (left === null || pace === null) return null;
  const tone = toneFor(left);
  // One point of slack, like the tick in the main window.
  const faster = 100 - left > pace + 1;
  return (
    <div className={`npace k${accountColour(account)}`}>
      <span className="npace-bar" title="The mark is where you would be if you used it evenly" aria-hidden="true">
        <i style={{ width: `${shown(left, mode)}%`, background: tone === "ok" ? undefined : `var(--${tone})` }} />
        <u style={{ left: `${shown(100 - pace, mode)}%` }} />
      </span>
      <span>{faster ? "Using it faster than the week allows" : "On a good pace for the week"}</span>
    </div>
  );
}
