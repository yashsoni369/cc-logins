/** The account in use, in its own colour: its number, and how it got there. */

import Avatar from "@/components/notch/Avatar";
import type { NotchData } from "@/components/notch/useNotchData";
import { accountColour } from "@/lib/accountColour";
import { ageText, bigLabel, bigText, DASH, describe, isMismatched, isSignedOut, isStale, refillText, shown, type Face } from "@/lib/notchFace";
import { buildGlide, type Glide } from "@/lib/notchForecast";
import { displayName, type Account } from "@/types";

// The chart's 0..100 across and up, in the 100 x 100 box it is drawn in.
const px = (x: number) => 4 + x * 0.9;
const py = (y: number) => 86 - y * 0.8;
const point = ([x, y]: [number, number]) => `${px(x).toFixed(1)} ${py(y).toFixed(1)}`;

function Chart({ glide, old }: { glide: Glide; old: boolean }) {
  const { runs, guess, now, ahead, refill, rising } = glide;
  const pathOf = (run: Array<[number, number]>) => `M${run.map(point).join("L")}`;
  // The label goes below the dot where the big number leaves no room above it.
  const room = old ? 24 : 12;
  const beside = rising ? now[0] < 63 + room : now[0] > 50 - room;
  const under = now[1] > 78 || (beside && now[1] > 26);
  const end = px(now[0]) > (under === rising ? 75 : 25);
  const label = [glide.outlook, glide.next].filter(Boolean).join(". ");
  return (
    <div className="nchart">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={label || "No estimate yet"}>
        {runs.map((run, i) => (
          <path key={i} d={`${pathOf(run)}L${px(run[run.length - 1]?.[0] ?? 0)} 86L${px(run[0]?.[0] ?? 0)} 86Z`} fill="#fff" fillOpacity={0.24} />
        ))}
        {guess.map((run, i) => (
          <path key={i} d={pathOf(run)} fill="none" stroke="#fff" strokeOpacity={0.7} strokeWidth={1.8} strokeDasharray="1 4" vectorEffect="non-scaling-stroke" />
        ))}
        <path d="M0 86H100" stroke="#fff" strokeOpacity={0.5} vectorEffect="non-scaling-stroke" />
        {refill !== null && <path d={`M${px(refill)} 40V86`} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
        {runs.map((run, i) => (
          <path key={i} d={pathOf(run)} fill="none" stroke="#fff" strokeWidth={2.6} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        ))}
        {ahead && (
          <path
            d={`M${point(now)}L${point(ahead)}`}
            fill="none"
            stroke="#fff"
            strokeWidth={2.4}
            strokeDasharray="3 5"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <span className={`nnow${end ? " end" : ""}${under ? " under" : ""}`} style={{ left: `${px(now[0])}%`, top: `${py(now[1])}%` }}>{old ? "Last known" : "Now"}</span>
      <span className="ndot" style={{ left: `${px(now[0])}%`, top: `${py(now[1])}%` }} />
      <span className="nlab" style={{ left: "4%" }}>{glide.outlook}</span>
      <span className="nlab" style={{ right: "4%" }}>{glide.next}</span>
    </div>
  );
}

export default function Hero({ account, face, data, now }: { account: Account; face: Face; data: NotchData; now: number }) {
  const { mode } = data;
  const main = face.by?.kind === "limit" ? face.by.limit : null;
  const rest = face.limits.filter((limit) => limit !== main);
  const signedOut = isSignedOut(account) || isMismatched(account);
  const drawn = buildGlide(account, face, data.samples, data, mode, data.clock, now);
  // Nothing can be spent while signed out, so an old forecast would mislead.
  const glide = drawn && signedOut ? { ...drawn, ahead: null, outlook: "" } : drawn;
  const stale = isStale(account) || data.outdated || signedOut;
  const age = stale ? ageText(account) : null;
  return (
    <section
      key={account.number}
      className={`nhero k${accountColour(account)}${glide?.rising ? " rising" : ""}${stale ? " is-stale" : ""}`}
      aria-label={describe(account, face, mode)}
    >
      <div className="nhero-top">
        <Avatar account={account} />
        <div className="cut">
          <h2 className="cut" title={displayName(account)}>{displayName(account)}</h2>
          <span className="s">{isSignedOut(account) ? "Signed out" : age ? `Updated ${age} ago` : "In use now"}</span>
        </div>
      </div>
      <div className="nnum">
        <b>{bigText(face, mode)}</b>
        <span>{bigLabel(face, mode)}</span>
      </div>
      {glide ? <Chart glide={glide} old={stale} /> : <div className="nchart" />}
      {rest.length > 0 && (
        <div className="nrest">
          {rest.map((limit) => (
            <span key={`${limit.key}:${limit.label}`}>
              {limit.label} <b>{limit.left === null ? DASH : `${shown(limit.left, mode)}%`}</b>
              {refillText(limit.window, data.clock, now) ? `, ${refillText(limit.window, data.clock, now)}` : ""}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
