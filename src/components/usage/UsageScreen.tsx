import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";

import { historySamples, historySeries } from "@/lib/api";
import { useClockFormat } from "@/lib/clockFormat";
import type { RangeKey } from "@/lib/dashboard";
import { isCompanyPlan, isPaused, moneyOf } from "@/lib/limits";
import { useNow } from "@/lib/time";
import {
  AT_LIMIT,
  PARTS,
  RANGE_TEXT,
  recordedDays,
  slotsFromDays,
  slotsFromSamples,
  topShare,
  weekHeat,
  WEEKDAYS,
  WEEKDAYS_LONG,
  workFromDays,
  workFromSamples,
  type Slot,
} from "@/lib/usageView";
import { clockAt, dollars, monthDay } from "@/lib/words";
import { displayName, isApiAccount, shortName, stableKey, type Account, type DayStat, type Sample } from "@/types";
import Avatar, { colourClass } from "../Avatar";
import { LoadingPane } from "../Loading";
import Segmented from "../ui/Segmented";
import AreaLine from "./AreaLine";
import Detail from "./Detail";

const RANGES: RangeKey[] = ["24h", "7d", "30d", "all"];
/** Enough detailed readings for every short range and for the weekly pattern. */
const SAMPLE_HOURS = 14 * 24;
const ALL_DAYS = 365;
/** Under this across the whole range, an account hardly did anything. */
const HARDLY = 20;
const ENOUGH_DAYS = 3;

interface Recorded {
  samples: Sample[];
  daily: DayStat[];
}

/** Reads every account's history on its own, so one unreadable account never blanks the rest. */
function useRecorded(accounts: Account[], refreshKey: unknown): Map<number, Recorded> | null {
  const [recorded, setRecorded] = useState<Map<number, Recorded> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      accounts.map(async (account) => {
        const key = await stableKey(account);
        const [samples, daily] = await Promise.all([
          historySamples(key, SAMPLE_HOURS).then((r) => r.data).catch(() => []),
          historySeries(key, ALL_DAYS).then((r) => r.data).catch(() => []),
        ]);
        return [account.number, { samples, daily }] as const;
      }),
    ).then((entries) => !cancelled && setRecorded(new Map(entries)));
    return () => {
      cancelled = true;
    };
    // A new snapshot is what brings new readings; `accounts` is derived from it.
  }, [refreshKey]);
  return recorded;
}

interface UsageScreenProps {
  accounts: Account[];
  /** Opens one account on arrival. A new `nonce` makes a repeat request count. */
  focus: { accountNumber: number; nonce: number } | null;
  refreshKey: unknown;
  threshold: number;
  onOpen: (accountNumber: number) => void;
  onSetEnabled: (accountNumber: number, enabled: boolean) => void;
  locked: boolean;
}

/** What your accounts did, from the readings kept on this computer. */
export default function UsageScreen({ accounts, focus, refreshKey, threshold, onOpen, onSetEnabled, locked }: UsageScreenProps) {
  const now = useNow();
  const clock = useClockFormat();
  const recorded = useRecorded(accounts, refreshKey);
  const [range, setRange] = useState<RangeKey>("7d");
  const [table, setTable] = useState(false);
  const [opened, setOpened] = useState<number | null>(focus?.accountNumber ?? null);
  const line = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (focus) setOpened(focus.accountNumber);
  }, [focus]);
  useEffect(() => {
    if (recorded && focus) document.getElementById(`usage-${focus.accountNumber}`)?.scrollIntoView({ block: "nearest" });
  }, [recorded !== null, focus]);

  const rows = useMemo(() => {
    const charted = accounts.filter((a) => !isApiAccount(a) && !a.usage?.openSpend);
    const of = (a: Account): Recorded => recorded?.get(a.number) ?? { samples: [], daily: [] };
    const all = recordedDays(charted.map((a) => of(a).daily), now);
    return charted.map((account) => {
      const { samples, daily } = of(account);
      const short = range === "24h" || range === "7d";
      const inRange = short ? samples.filter((s) => Date.parse(s.timestamp) >= now - (range === "24h" ? 1 : 7) * 86_400_000) : [];
      const slots: Slot[] = short ? slotsFromSamples(samples, range, now) : slotsFromDays(daily, range === "30d" ? 30 : all, now);
      const seen = slots.filter((s): s is Slot & { peak: number } => s.peak !== null);
      return {
        account,
        slots,
        inRange,
        peak: seen.length ? Math.round(Math.max(...seen.map((s) => s.peak))) : null,
        average: seen.length ? Math.round(seen.reduce((t, s) => t + s.peak, 0) / seen.length) : null,
        // Which limit the peak was, when the readings still say.
        peakOf: inRange.reduce<{ pct: number; name: string } | null>((top, s) => {
          if (top && s.bindingPct <= top.pct) return top;
          return { pct: s.bindingPct, name: s.sevenDayPct === s.bindingPct ? "7d" : s.fiveHourPct === s.bindingPct ? "5h" : "" };
        }, null)?.name,
        hits: seen.filter((s) => s.peak >= AT_LIMIT).length,
        // Dollars are a different kind of work, so company plans stay out of the comparison.
        work: isCompanyPlan(account) ? 0 : short ? workFromSamples(inRange) : workFromDays(slots, daily),
      };
    });
  }, [accounts, recorded, range, now]);

  const heat = useMemo(() => {
    const only = opened !== null ? recorded?.get(opened)?.samples : undefined;
    return weekHeat(only ? [only] : rows.map((r) => recorded?.get(r.account.number)?.samples ?? []));
  }, [recorded, rows, opened]);

  if (!recorded) return <LoadingPane label="Reading your history" />;

  const words = RANGE_TEXT[range];
  const count = rows[0]?.slots.length ?? 0;
  const top = topShare(rows.map((r) => ({ number: r.account.number, work: r.work })));
  const topAccount = accounts.find((a) => a.number === top?.number);
  const measured = rows.filter((r) => r.peak !== null);
  const title =
    top && topAccount
      ? `${displayName(topAccount)} did ${top.share}% of the work`
      : measured.length === 1 && measured[0]
        ? `${displayName(measured[0].account)} reached ${measured[0].peak}% at most`
        : measured.length === 0
          ? "Nothing recorded yet"
          : "Not much has happened yet";
  const text = measured.length === 0 ? "Your use is written down from now on, so this fills in by itself." : `${words.over}. Taller means more of that account was used.`;

  const moment = (slot: Slot) => {
    if (range === "30d" || range === "all") return monthDay(new Date(slot.from).toISOString()) ?? "";
    const day = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(slot.from);
    return `${range === "7d" ? `${day} ` : ""}${clockAt(slot.from, clock)}`;
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget;
    const plot = box.querySelector(".pl")?.getBoundingClientRect();
    const i = plot ? Math.floor(((e.clientX - plot.left) / plot.width) * count) : -1;
    const slot = rows[0]?.slots[i];
    if (line.current) line.current.style.opacity = slot ? "0.5" : "0";
    if (!plot || !slot) {
      delete box.dataset.tip;
      return;
    }
    if (line.current) line.current.style.left = `${plot.left - box.getBoundingClientRect().left + ((i + 0.5) / count) * plot.width}px`;
    box.dataset.tip = [
      moment(slot),
      ...rows.map((r) => {
        const peak = r.slots[i]?.peak;
        return `${displayName(r.account)}: ${peak == null ? "not measured" : `${Math.round(peak)}% used`}`;
      }),
    ].join("\n");
  };

  const said: Array<{ key: string; bold: string; rest: string; resume?: Account }> = [];
  for (const r of rows) {
    if (r.peak === null || r.peak >= HARDLY || rows.length < 2) continue;
    const paused = isPaused(r.account);
    // One quiet afternoon says nothing about an account.
    if (!paused && (recorded.get(r.account.number)?.daily.length ?? 0) < ENOUGH_DAYS) continue;
    said.push({
      key: `idle-${r.account.number}`,
      bold: `${displayName(r.account)} is hardly used.`,
      rest: paused ? "It is paused, so nothing moves to it." : `It never went above ${HARDLY}%.`,
      resume: paused ? r.account : undefined,
    });
  }
  const fullDays = new Set(rows.flatMap((r) => slotsFromDays(recorded.get(r.account.number)?.daily ?? [], 30, now).filter((s) => (s.peak ?? 0) >= AT_LIMIT).map((s) => s.from))).size;
  if (fullDays > 0) {
    said.push({
      key: "full",
      bold: `An account hit its limit on ${fullDays === 1 ? "1 day" : `${fullDays} days`} in the last 30.`,
      rest: `Switching before ${threshold}% gives you fewer of those.`,
    });
  }
  const refills = accounts
    .filter((a) => !isPaused(a))
    .map((a) => Date.parse(a.usage?.fiveHour?.resetsAt ?? ""))
    .filter((ms) => ms > now)
    .sort((a, b) => a - b);
  if (refills.length >= 3) {
    const together = refills.filter((ms) => ms - (refills[0] ?? 0) <= 3_600_000).length;
    said.push(
      together >= 3
        ? { key: "refills", bold: `${together} accounts reset within the same hour.`, rest: "They all come back at once, and then you wait a long time. Pausing one for a while spreads them out." }
        : { key: "refills", bold: "Your accounts reset at different times.", rest: "That is good: one is usually ready." },
    );
  }

  const openedRow = rows.find((r) => r.account.number === opened);
  const spending = accounts.map((a) => ({ a, money: isApiAccount(a) || isCompanyPlan(a) ? moneyOf(a) : null })).filter((x) => x.money !== null);

  return (
    <>
      <div className="top">
        <div>
          <h1>{title}</h1>
          <p>{text}</p>
        </div>
        <Segmented ariaLabel="How far back" value={range} options={RANGES.map((id) => ({ id, label: RANGE_TEXT[id].label }))} onChange={setRange} />
      </div>

      <div className="cols">
        <section>
          {table ? (
            <table>
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Average used</th>
                  <th scope="col">Highest</th>
                  <th scope="col">Times it hit the limit</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.account.number}>
                    <td>{displayName(r.account)}</td>
                    <td>{r.average === null ? "–" : `${r.average}%`}</td>
                    <td>{r.peak === null ? "–" : `${r.peak}%`}</td>
                    <td>{r.peak === null ? "–" : r.hits}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <>
              <div className="chart" onPointerMove={onMove} onPointerLeave={() => line.current && (line.current.style.opacity = "0")}>
                {rows.map((r) => (
                  <button
                    key={r.account.number}
                    id={`usage-${r.account.number}`}
                    type="button"
                    className={`ur ${colourClass(r.account)}`}
                    aria-expanded={opened === r.account.number}
                    onClick={() => setOpened(opened === r.account.number ? null : r.account.number)}
                  >
                    <span className="lab">
                      <Avatar account={r.account} small />
                      <span>
                        <b title={displayName(r.account)}>{shortName(r.account)}</b>
                        <span className="s m">{r.peak === null ? "No usage" : `${r.peakOf ? `${r.peakOf}, highest` : "Highest"} ${r.peak}%`}</span>
                      </span>
                    </span>
                    <span className="pl">
                      {r.peak === null ? <span className="none">Nothing recorded in this time</span> : <AreaLine slots={r.slots} />}
                      {r.slots.map((s, i) =>
                        (s.peak ?? 0) >= AT_LIMIT ? <span key={s.from} className="hit" style={{ left: `${((i + 0.5) / count) * 100}%` }} /> : null,
                      )}
                      {r.hits > 0 && <span className="sr">, hit the limit {r.hits} times</span>}
                    </span>
                  </button>
                ))}
                <span className="cx" ref={line} />
              </div>
              <div className="ax chart-ax" aria-hidden="true">
                <span>{words.ago || (rows[0]?.slots[0] ? monthDay(new Date(rows[0].slots[0].from).toISOString()) : "")}</span>
                <span>Now</span>
              </div>
            </>
          )}
          <div className="row s m" style={{ marginTop: 12 }}>
            {!table && (
              <span className="key">
                <i />
                Hit the limit
              </span>
            )}
            <span className="sp" />
            <button type="button" className="btn q s" onClick={() => setTable(!table)}>
              {table ? "Show the chart" : "Show as a table"}
            </button>
          </div>

          {openedRow && (
            <Detail
              key={openedRow.account.number}
              account={openedRow.account}
              samples={recorded.get(openedRow.account.number)?.samples ?? []}
              inRange={openedRow.inRange}
              slots={openedRow.slots}
              average={openedRow.average}
              peak={openedRow.peak}
              range={range}
              now={now}
              threshold={threshold}
              others={rows.filter((r) => r !== openedRow)}
              onOpen={() => onOpen(openedRow.account.number)}
              onClose={() => setOpened(null)}
            />
          )}

          {spending.map(({ a, money }) => (
            <div className="st" key={a.number}>
              <Avatar account={a} />
              <div style={{ flex: 1 }}>
                <b>
                  {displayName(a)}: {dollars(money?.spent ?? 0, money?.currency)} this month
                </b>
                <p>
                  {money?.left == null ? "No limit set." : `${dollars(money.left, money.currency)} left${money.of ? ` of ${dollars(money.of, money.currency)}` : ""}.`}{" "}
                  {money?.estimate ? "Estimated from this computer." : "Reported by Claude."}
                </p>
              </div>
              <button type="button" className="btn" onClick={() => onOpen(a.number)}>
                See spending
              </button>
            </div>
          ))}
        </section>

        <section>
          <h2>When you use {openedRow ? displayName(openedRow.account) : "Claude"} most</h2>
          <p className="m s" style={{ marginTop: 4 }}>
            {heat.busiest
              ? `Busiest on ${WEEKDAYS_LONG[heat.busiest.day]?.slice(0, -1)} ${PARTS[heat.busiest.part]?.toLowerCase()}s, over the last 2 weeks`
              : "This fills in after a few days of use."}
          </p>
          <div className="heat">
            <span />
            {PARTS.map((p) => (
              <span className="h" key={p}>
                {p}
              </span>
            ))}
            {heat.cells.map((row, day) => [
              <span key={WEEKDAYS[day]}>{WEEKDAYS[day]}</span>,
              ...row.map((cell, part) => {
                const label = `${WEEKDAYS_LONG[day]?.slice(0, -1)} ${PARTS[part]?.toLowerCase()}`;
                const value = cell.share === null ? "Not measured" : `${Math.round(cell.share)}% of your use`;
                const strength = cell.share === null || heat.max === 0 ? 0 : (cell.share / heat.max) * 74;
                return (
                  <i
                    key={`${day}-${part}`}
                    role="img"
                    className={cell.share === null ? "none" : undefined}
                    style={cell.share === null ? undefined : { background: `color-mix(in oklab, var(--ink) ${Math.round(6 + strength)}%, var(--ground))` }}
                    data-tip={`${value}\n${label}`}
                    aria-label={`${label}: ${value}`}
                  />
                );
              }),
            ])}
          </div>
          <div className="say">
            {said.map((x) => (
              <p key={x.key}>
                <b>{x.bold}</b> <span className="m">{x.rest}</span>{" "}
                {x.resume && (
                  <button type="button" className="link" disabled={locked} onClick={() => x.resume && onSetEnabled(x.resume.number, true)}>
                    Resume it
                  </button>
                )}
              </p>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
