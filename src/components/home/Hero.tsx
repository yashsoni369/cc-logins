import { useMemo } from "react";

import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode } from "@/lib/displayMode";
import { glideData } from "@/lib/glideData";
import { isStale, planLimits, readingOf, signInOf, type PlanLimit, type Reading } from "@/lib/limits";
import { useAccountHistory } from "@/lib/useAccountHistory";
import { ageSeconds, dollars, duration } from "@/lib/words";
import { displayName, type Account, type Sample } from "@/types";
import Avatar, { colourClass } from "../Avatar";
import Icon from "../Icon";
import { limitNote } from "../LimitLines";
import Glide from "./Glide";
import LimitGraph, { LimitBar } from "./LimitGraph";

/** The big number of an account billed in dollars, and what it is about. */
function figure(reading: Reading): { text: string; caption: string } {
  if (reading.kind !== "money") return { text: "–", caption: "no usage data yet" };
  const { money } = reading;
  if (money.left === null) return { text: dollars(money.spent, money.currency), caption: "spent this month, no limit" };
  if (money.prepaid) return { text: dollars(money.left, money.currency), caption: "of credit left" };
  return { text: dollars(money.left, money.currency), caption: `left of ${dollars(money.of ?? 0, money.currency)} this month` };
}

/** The account in use: one small graph per limit, or one of its dollars. */
export default function Hero({
  account,
  accounts,
  samplesOf,
  countFable,
  now,
  offline,
  onOpen,
}: {
  account: Account;
  accounts: Account[];
  samplesOf: (account: Account) => Sample[];
  countFable: boolean;
  now: number;
  offline: boolean;
  onOpen: () => void;
}) {
  const mode = useDisplayMode();
  const clock = useClockFormat();
  const reading = readingOf(account, countFable);
  const { text, caption } = figure(reading);
  const limits = planLimits(account);
  const graphs = limits.filter((l): l is PlanLimit & { used: number } => l.kind !== "model" && l.used !== null);
  const bars = limits.filter((l) => l.kind === "model" || l.used === null);
  const history = useAccountHistory(account, 7 * 24, reading.kind === "money");

  const chart = useMemo(
    () =>
      reading.kind === "money"
        ? glideData({ accounts, account, reading, samples: history.samples, daily: history.daily, samplesOf, now, mode, clock })
        : null,
    [accounts, account, reading, history, samplesOf, now, mode, clock],
  );
  // The line climbs when it counts what is spent, so the number moves out of its way.
  const rising = reading.kind === "money" && reading.money.left === null;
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
      {limits.length > 0 ? (
        <>
          <div className="lgs">
            {graphs.map((limit) => (
              <LimitGraph key={limit.id} limit={limit} input={{ accounts, samples: history.samples, samplesOf, now, mode, clock }} old={old || ended} ended={ended} />
            ))}
          </div>
          {(bars.length > 0 || reading.kind === "credits") && (
            <div className="lbs-rows">
              {bars.map((limit) => (
                <LimitBar key={limit.id} limit={limit} note={ended ? "" : limitNote(limit, account, clock, now)} mode={mode} />
              ))}
              {reading.kind === "credits" && (
                <p className="lb-pay">
                  <b>Credits</b> {reading.money.left === null ? `${dollars(reading.money.spent, reading.money.currency)} spent, no limit` : `${dollars(reading.money.left, reading.money.currency)} left, in use because the plan is used up`}
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="num">
            <b className={text.length > 5 ? "long" : undefined}>{text}</b>
            <span>{caption}</span>
          </div>
          {chart ? (
            <Glide data={ended ? { ...chart, ahead: null, outcome: null } : chart} old={old || ended} />
          ) : (
            <p className="hero-quiet">
              {account.checksRefused ? "Claude is limiting how often it can be asked. CC Logins tries again by itself." : "The numbers appear after the first check."}
            </p>
          )}
        </>
      )}
    </section>
  );
}
