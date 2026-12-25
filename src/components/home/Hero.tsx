import { useMemo } from "react";

import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode } from "@/lib/displayMode";
import { glideData } from "@/lib/glideData";
import { isStale, planLimits, readingOf, signInOf, type PlanLimit, type Reading } from "@/lib/limits";
import { useAccountHistory } from "@/lib/useAccountHistory";
import { ageSeconds, dollars, duration, refillTime, shownPct } from "@/lib/words";
import { displayName, type Account, type Sample } from "@/types";
import Avatar, { colourClass } from "../Avatar";
import Icon from "../Icon";
import Glide from "./Glide";

/** When a limit fills up again, in the account's own words. */
export function refillText(limit: PlanLimit, clock: Parameters<typeof refillTime>[1], now: number): string {
  const when = refillTime(limit.resetsAt, clock, now);
  if (when) return when;
  return limit.kind === "fiveHour" && limit.used === 0 ? "Starts when you use it" : "";
}

function figure(reading: Reading, mode: "used" | "left"): { text: string; caption: string } {
  if (reading.kind === "none") return { text: "–", caption: "no usage data yet" };
  if (reading.kind === "plan") {
    const { limit } = reading;
    const part = limit.kind === "fiveHour" ? null : limit.kind === "week" ? "this week" : `of ${limit.name} this week`;
    return {
      text: `${shownPct(limit.used, mode)}%`,
      caption: part ? `${mode} ${part}` : mode === "left" ? "left of the 5-hour limit" : "of the 5-hour limit used",
    };
  }
  const { money } = reading;
  const credits = reading.kind === "credits";
  if (money.left === null) {
    return { text: dollars(money.spent, money.currency), caption: credits ? "spent on credits, no limit" : "spent this month, no limit" };
  }
  if (credits) return { text: dollars(money.left, money.currency), caption: "of credits left, your plan is empty" };
  if (money.prepaid) return { text: dollars(money.left, money.currency), caption: "of credit left" };
  return { text: dollars(money.left, money.currency), caption: `left of ${dollars(money.of ?? 0, money.currency)} this month` };
}

/** The account in use: what is left, how it got here, and where it is heading. */
export default function Hero({
  account,
  accounts,
  samplesOf,
  switchAt,
  countFable,
  now,
  offline,
  onOpen,
}: {
  account: Account;
  accounts: Account[];
  samplesOf: (account: Account) => Sample[];
  switchAt: number | null;
  countFable: boolean;
  now: number;
  offline: boolean;
  onOpen: () => void;
}) {
  const mode = useDisplayMode();
  const clock = useClockFormat();
  const reading = readingOf(account, countFable);
  const { text, caption } = figure(reading, mode);
  const longWindow = reading.kind === "plan" && reading.limit.kind !== "fiveHour";
  const history = useAccountHistory(account, longWindow ? 7 * 24 : 24, reading.kind === "money");

  const chart = useMemo(
    () => glideData({ accounts, account, reading, samples: history.samples, daily: history.daily, samplesOf, switchAt, now, mode, clock }),
    [accounts, account, reading, history, samplesOf, switchAt, now, mode, clock],
  );
  const main = reading.kind === "plan" ? reading.limit.id : null;
  const others = planLimits(account).filter((l) => l.id !== main);
  // The line climbs when it counts what is used or spent, so the number moves out of its way.
  const rising = reading.kind === "plan" ? mode === "used" : reading.kind !== "none" && reading.money.left === null;
  // When the line runs high under the number, the chart starts lower instead of crossing it.
  const middle = chart ? (chart.from + chart.to) / 2 : 0;
  const later = chart ? Math.max(chart.now, middle) : 0;
  const ahead = chart?.ahead && chart.ahead.t > later ? chart.current + ((chart.ahead.h - chart.current) * (later - chart.now)) / (chart.ahead.t - chart.now) : 0;
  const crosses =
    chart !== null &&
    [...chart.runs.flat(), { t: chart.now, h: chart.current + 14 }, { t: later, h: ahead }].some((p) => (rising ? p.t < middle : p.t >= middle) && p.h > 56);
  // Nothing can be used while signed out, so a forecast would mislead.
  const ended = signInOf(account, now).kind === "ended";
  const age = account.usageAgeSeconds ?? ageSeconds(account.usageFetchedAt, now);
  const old = (offline || isStale(account)) && age !== null && age >= 60;

  return (
    <section
      className={`hero ${colourClass(account)}${rising ? " rising" : ""}${crosses ? " below" : ""}`}
      style={{ viewTransitionName: `acc-${account.number}` }}
      aria-label={`${displayName(account)}, in use now`}
    >
      <div className="hero-head">
        <Avatar account={account} />
        <div>
          <h2>{displayName(account)}</h2>
          <span className="s">{ended ? "Signed out" : "In use now"}{old ? `, updated ${duration(age * 1000)} ago` : ""}</span>
        </div>
        <button type="button" className="ib" aria-label={`${displayName(account)}, details`} onClick={onOpen}>
          <Icon name="more" />
        </button>
      </div>
      <div className="num">
        <b className={text.length > 5 ? "long" : undefined}>{text}</b>
        <span>{caption}</span>
      </div>
      {chart ? (
        <Glide data={ended ? { ...chart, ahead: null, outcome: null } : chart} old={old || ended} />
      ) : (
        <p className="hero-quiet">
          {account.checksRefused ? "Claude is limiting how often it can be asked. CC Logins tries again by itself." : "The graph starts after the first check."}
        </p>
      )}
      {others.length > 0 && (
        <div className="wks">
          {others.map((l) => (
            <div className="wk" key={l.id}>
              <span className="wl">{l.name}</span>
              <div className="mt">{l.used !== null && <i style={{ width: `${shownPct(l.used, mode)}%` }} />}</div>
              <b>{l.used === null ? "–" : `${shownPct(l.used, mode)}% ${mode}`}</b>
              <span className="wr">{refillText(l, clock, now)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
