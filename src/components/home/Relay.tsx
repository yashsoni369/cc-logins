import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode } from "@/lib/displayMode";
import type { Forecast, ForecastSegment } from "@/lib/forecast";
import { amountText } from "@/lib/headline";
import { signInOf } from "@/lib/limits";
import { aboutClock, clockAt } from "@/lib/words";
import { FORECAST_HOURS } from "@/lib/useForecast";
import { displayName, type Account } from "@/types";
import { colourClass } from "../Avatar";

const HOUR = 3_600_000;
/** Shorter than this there is no room for words, only colour. */
const SLIVER = 25 * 60_000;

/** The strip: who carries the next 12 hours, in each account's colour. */
export default function Relay({
  accounts,
  forecast,
  now,
  countFable = false,
  onOpen,
}: {
  accounts: Account[];
  forecast: Forecast;
  now: number;
  countFable?: boolean;
  onOpen?: (accountNumber: number) => void;
}) {
  const clock = useClockFormat();
  const mode = useDisplayMode();
  const end = now + FORECAST_HOURS * HOUR;

  const block = (s: ForecastSegment) => {
    const account = s.account === null ? undefined : accounts.find((a) => a.number === s.account);
    const name = account ? displayName(account) : "Nothing left";
    const beyond = s.to >= end - 1000;
    const amount = account ? amountText(account, countFable, mode) : null;
    const until = account && signInOf(account, now).kind === "ended"
      ? "signed out"
      : s.credits
      ? "on paid credits"
      : !s.sure
        ? forecast.unsure === "noReading" || !amount
          ? "no usage data yet"
          : `${amount}, too little use to say how long`
        : beyond
          ? account
            ? `lasts past ${clockAt(end, clock)}`
            : "for now"
          : `until about ${aboutClock(s.to, clock)}`;
    const sliver = s.to - s.from < SLIVER;
    const tip = `${name}\n${s.sure || s.credits ? `${clockAt(s.from, clock)} to ${clockAt(s.to, clock)}` : until}`;
    const className = `bl ${account ? colourClass(account) : "gap"}${s.sure ? "" : " maybe"}${sliver ? " sl" : ""}`;
    const body = sliver ? null : (
      <>
        <b>{name}</b>
        <span>{until}</span>
      </>
    );
    const style = { flex: `${Math.max(5, (s.to - s.from) / 60_000)} 1 0` };
    const label = `${name}, from ${clockAt(s.from, clock)}, ${until}`;
    return account && onOpen ? (
      <button key={s.from} type="button" className={className} style={style} data-tip={tip} aria-label={label} onClick={() => onOpen(account.number)}>
        {body}
      </button>
    ) : (
      <div key={s.from} className={className} style={style} data-tip={tip} role="img" aria-label={label}>
        {body}
      </div>
    );
  };

  return (
    <div className="relay" role="group" aria-label="Your next 12 hours">
      <div className="band">{forecast.segments.map(block)}</div>
      <div className="ax" aria-hidden="true">
        <span>Now</span>
        {[3, 6, 9, 12].map((h) => (
          <span key={h}>{clockAt(now + h * HOUR, clock)}</span>
        ))}
      </div>
    </div>
  );
}

/** The strip before there is anything to put in it. */
export function EmptyRelay({ now }: { now: number }) {
  const clock = useClockFormat();
  return (
    <div className="relay" role="group" aria-label="Your next 12 hours">
      <div className="band">
        <div className="bl gap" style={{ flex: 1 }}>
          <b>Your next 12 hours</b>
          <span>Add an account to fill this in</span>
        </div>
      </div>
      <div className="ax" aria-hidden="true">
        <span>Now</span>
        <span>{clockAt(now + FORECAST_HOURS * HOUR, clock)}</span>
      </div>
    </div>
  );
}
