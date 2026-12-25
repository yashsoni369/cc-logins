import { useEffect, useState, type FormEvent } from "react";

import { refreshBilling, setBillingKey, setBillingLimits } from "@/lib/api";
import { useClockFormat } from "@/lib/clockFormat";
import { moneyOf } from "@/lib/limits";
import { dayOrTime, dollars, monthDay, refillTime } from "@/lib/words";
import { formatUsd, isApiAccount, type Account, type DailySpend } from "@/types";

const stored = (value: number | undefined) => (value == null ? "" : String(value));

/** `""` is no limit; "$1,200.50" is 1200.5; anything else is not an amount. */
function parseUsd(text: string): number | null | undefined {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** One bar per day of this month, as tall as that day cost. */
function DayBars({ daily }: { daily: DailySpend[] }) {
  const max = Math.max(...daily.map((d) => d.usd), 0);
  const label = (day: string) => monthDay(`${day}T00:00:00Z`) ?? day;
  const total = daily.reduce((sum, d) => sum + d.usd, 0);
  return (
    <div>
      <div className="days" role="img" aria-label={`Spending per day, ${formatUsd(total)} in all`}>
        {daily.map((d) => (
          <i key={d.day} style={{ height: max > 0 ? `${(d.usd / max) * 96}%` : 0 }} data-tip={`${formatUsd(d.usd)}\n${label(d.day)}`} />
        ))}
      </div>
      <div className="ax" aria-hidden="true">
        <span>{label(daily[0]?.day ?? "")}</span>
        <span>Today</span>
      </div>
    </div>
  );
}

/** The dollars side of an account: a company plan reads it, an API key can also set its limits. */
export default function Spending({ account, now, locked }: { account: Account; now: number; locked: boolean }) {
  const clock = useClockFormat();
  const money = moneyOf(account);
  const api = isApiAccount(account);
  if (!money) return api ? <ApiDetails account={account} now={now} locked={locked} /> : null;
  const again = refillTime(money.resetsAt, clock, now);
  const line =
    money.left === null
      ? "No limit is set, so it never runs out"
      : money.prepaid
        ? `${dollars(money.left)} of credit left`
        : `${dollars(money.left, money.currency)} left of ${api ? "your" : "the"} ${dollars(money.of ?? 0, money.currency)} limit`;
  return (
    <>
      <div>
        <h2>
          {money.estimate ? "About " : ""}
          {dollars(money.spent, money.currency)} spent this month
        </h2>
        <p className="m">
          {line}.{again ? ` Starts again ${again}.` : ""}
        </p>
      </div>
      {money.leftPct !== null && (
        <div className="lim">
          <div className="track" role="img" aria-label={`${Math.round(money.leftPct)}% left`}>
            <i className={money.leftPct <= 10 ? "r" : money.leftPct <= 25 ? "w" : ""} style={{ width: `${money.leftPct}%` }} />
          </div>
          {!api && <p className="s m">Your company sets this limit. There is no 5-hour or weekly limit here.</p>}
        </div>
      )}
      {!api && money.leftPct === null && <p className="s m">Your company pays for this one by use. There is no 5-hour or weekly limit here.</p>}
      {api && <ApiDetails account={account} now={now} locked={locked} />}
    </>
  );
}

function ApiDetails({ account, now, locked }: { account: Account; now: number; locked: boolean }) {
  const billing = account.billing;
  const clock = useClockFormat();
  const [limit, setLimit] = useState(stored(billing?.monthlyLimitUsd));
  const [balance, setBalance] = useState(stored(billing?.prepaidBalanceUsd));
  const [key, setKey] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<"limits" | "key" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Saved somewhere else: show what is stored.
  useEffect(() => {
    setLimit(stored(billing?.monthlyLimitUsd));
    setBalance(stored(billing?.prepaidBalanceUsd));
  }, [billing?.monthlyLimitUsd, billing?.prepaidBalanceUsd]);

  const run = async (what: "limits" | "key" | "refresh", action: () => Promise<unknown>, fallback: string) => {
    setBusy(what);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const saveLimits = (e: FormEvent) => {
    e.preventDefault();
    const monthly = parseUsd(limit);
    const prepaid = parseUsd(balance);
    if (monthly === undefined || prepaid === undefined) {
      setError("Type an amount like 50 or 200.00, or leave it empty for no limit.");
      return;
    }
    void run("limits", () => setBillingLimits(account.number, monthly, prepaid), "Couldn't save the limits.");
  };
  const saveKey = async (e: FormEvent) => {
    e.preventDefault();
    const value = key.trim();
    if (!value) return;
    // Cleared at once, win or lose: the key must not sit in memory.
    setKey("");
    if (await run("key", () => setBillingKey(account.number, value), "Couldn't save the key.")) setAsking(false);
  };

  const off = locked || busy !== null;
  const changed = limit !== stored(billing?.monthlyLimitUsd) || balance !== stored(billing?.prepaidBalanceUsd);
  const since = monthDay(billing?.estimatedSince);
  const set = monthDay(billing?.balanceSetAt);
  const thisMonth = billing?.daily.filter((d) => d.day.slice(0, 7) === new Date(now).toISOString().slice(0, 7)) ?? [];

  return (
    <>
      {billing && (
        <p className="s m">
          Today {formatUsd(billing.todayUsd)}. Last 7 days {formatUsd(billing.last7dUsd)}.
        </p>
      )}
      {thisMonth.length > 0 && <DayBars daily={thisMonth} />}
      {billing && billing.byModel.length > 0 && (
        <div>
          <h3>Most of it went on</h3>
          <table>
            <tbody>
              {billing.byModel.slice(0, 3).map((m) => (
                <tr key={m.model}>
                  <td>{m.model}</td>
                  <td className="r">{formatUsd(m.usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={saveLimits} className="ops">
        <div className="field">
          <label htmlFor="spend-limit">Stop using it after, per month</label>
          <input id="spend-limit" type="text" inputMode="decimal" autoComplete="off" placeholder="No limit" value={limit} disabled={off} onChange={(e) => setLimit(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="spend-balance">Credit you have bought</label>
          <input
            id="spend-balance"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Not set"
            value={balance}
            disabled={off}
            aria-describedby="spend-balance-note"
            onChange={(e) => setBalance(e.target.value)}
          />
          <p id="spend-balance-note" className="s m">
            Claude doesn't share this number with apps. Copy it from the billing page of the Claude Console, and what you spend from then on is taken off.
            {set ? ` You typed it on ${set}.` : ""}
          </p>
        </div>
        {(changed || busy === "limits") && (
          <div>
            <button type="submit" className="btn p" disabled={off}>
              {busy === "limits" ? "Saving…" : "Save"}
            </button>
          </div>
        )}
      </form>

      <div>
        {billing?.hasAdminKey ? (
          <>
            <b>These numbers are exact</b>
            <p className="m s" style={{ margin: "3px 0 10px" }}>
              Read from your organisation's bill with the admin key{billing.adminKeyHint ? ` ending ${billing.adminKeyHint}` : ""}.
            </p>
          </>
        ) : (
          <>
            <b>{billing ? "These numbers are estimates" : "No numbers yet"}</b>
            <p className="m s" style={{ margin: "3px 0 10px" }}>
              Counted from Claude Code on this computer{since ? ` since ${since}` : ""}. Use before that, or on other computers, is not included. Add an admin
              key to see the exact bill.
            </p>
          </>
        )}
        {asking && (
          <form onSubmit={(e) => void saveKey(e)} className="field" style={{ marginBottom: 10 }}>
            <label htmlFor="admin-key">Admin key</label>
            <input id="admin-key" type="password" autoComplete="off" spellCheck={false} autoFocus placeholder="sk-ant-admin01-…" value={key} disabled={off} onChange={(e) => setKey(e.target.value)} />
            <p className="s m">You make it in the Claude Console, under Settings, Admin keys. It is only used to read your bill.</p>
            <div className="row">
              <button type="button" className="btn" onClick={() => (setKey(""), setAsking(false))}>
                Cancel
              </button>
              <button type="submit" className="btn p" disabled={off || key.trim() === ""}>
                {busy === "key" ? "Checking…" : "Save key"}
              </button>
            </div>
          </form>
        )}
        <div className="row wrap">
          {billing?.hasAdminKey ? (
            <button type="button" className="btn" disabled={off} onClick={() => void run("key", () => setBillingKey(account.number, null), "Couldn't remove the key.")}>
              Remove admin key
            </button>
          ) : (
            !asking && (
              <button type="button" className="btn" disabled={off} onClick={() => setAsking(true)}>
                Add admin key
              </button>
            )
          )}
          <button type="button" className="btn q" disabled={off} onClick={() => void run("refresh", refreshBilling, "Couldn't check the spending.")}>
            {busy === "refresh" ? "Checking…" : "Check spending again"}
          </button>
        </div>
        {billing?.fetchedAt && (
          <p className="s m" style={{ marginTop: 8 }}>
            Spending checked {new Date(billing.fetchedAt).toDateString() === new Date(now).toDateString() ? dayOrTime(billing.fetchedAt, clock, now) : monthDay(billing.fetchedAt)}
          </p>
        )}
        {(error ?? billing?.error) && (
          <p className="err" role="alert" style={{ marginTop: 8 }}>
            {error ?? billing?.error}
          </p>
        )}
      </div>
    </>
  );
}
