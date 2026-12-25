import { useEffect, useState } from "react";

import { useClockFormat } from "@/lib/clockFormat";
import { useDisplayMode } from "@/lib/displayMode";
import { headline, type HeadAction } from "@/lib/headline";
import type { Outlook } from "@/lib/useForecast";
import { displayName, type Account, type DaemonPhase } from "@/types";
import Icon from "../Icon";
import AccountRow from "./AccountRow";
import Hero from "./Hero";
import RefreshReading from "./RefreshReading";
import Relay from "./Relay";

export interface RowError {
  accountNumber: number;
  message: string;
}

export interface HomeActions {
  add: () => void;
  open: (accountNumber: number) => void;
  switchTo: (accountNumber: number) => void;
  signIn: (accountNumber: number) => void;
  restart: () => void;
  retry: () => void;
  stay: () => void;
  autoOn: () => void;
  resume: () => void;
}

interface HomeScreenProps {
  accounts: Account[];
  outlook: Outlook;
  phase: DaemonPhase | undefined;
  auto: boolean;
  countFable: boolean;
  now: number;
  /** The numbers could not be read just now. */
  offline: boolean;
  actions: HomeActions;
  locked: boolean;
  switching: number | null;
  signingIn: number | null;
  errors: RowError[];
}

/** Ticks every second while a countdown is on screen; otherwise the shared clock is enough. */
function useSecond(on: boolean, now: number): number {
  const [second, setSecond] = useState(now);
  useEffect(() => {
    if (!on) return;
    setSecond(Date.now());
    const id = window.setInterval(() => setSecond(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return on ? second : now;
}

export default function HomeScreen(props: HomeScreenProps) {
  const { accounts, outlook, phase, auto, countFable, now, offline, actions, locked, errors } = props;
  const clock = useClockFormat();
  const mode = useDisplayMode();
  const second = useSecond(phase?.kind === "warning", now);

  const active = accounts.find((a) => a.active) ?? null;
  const others = accounts.filter((a) => a !== active);
  const nextNumber = outlook.next?.number ?? null;
  const errorFor = (a: Account) => errors.find((e) => e.accountNumber === a.number)?.message ?? null;

  const head = headline({ accounts, forecast: outlook.forecast, phase, auto, countFable, offline, next: outlook.next, now: second, clock, mode });
  const run = (a: HeadAction) => {
    if (a.do === "switch" || a.do === "use") actions.switchTo(a.account);
    else if (a.do === "signIn") actions.signIn(a.account);
    else actions[a.do]();
  };
  // These still work while a switch is stuck or the numbers are old.
  const always = (a: HeadAction) => a.do === "restart" || a.do === "retry" || a.do === "stay";

  return (
    <>
      <div className="top">
        <div>
          <h1>{outlook.ready ? head.title : active ? `You're on ${displayName(active)}` : "Your accounts"}</h1>
          <p>{outlook.ready ? head.text : "Reading your recent use…"}</p>
        </div>
        <div className="row">
          {outlook.ready &&
            head.actions.map((a) => (
              <button key={a.label} type="button" className={`btn${a.main ? " p" : ""}`} disabled={locked && !always(a)} onClick={() => run(a)}>
                {a.do === "add" && <Icon name="plus" />}
                {a.label}
              </button>
            ))}
        </div>
      </div>

      {active && <Relay accounts={accounts} forecast={outlook.forecast} now={now} countFable={countFable} onOpen={actions.open} />}

      <div className={`grid${active ? "" : " wide"}`}>
        {active && (
          <div className="stack">
            <Hero
              account={active}
              accounts={accounts}
              samplesOf={outlook.samplesOf}
              switchAt={outlook.switchAt}
              countFable={countFable}
              now={now}
              offline={offline}
              onOpen={() => actions.open(active.number)}
            />
            {errorFor(active) && (
              <p className="err" role="alert">
                {errorFor(active)}
              </p>
            )}
          </div>
        )}
        <section>
          <div className="oh">
            <h2>{active ? "Your other accounts" : "Your accounts"}</h2>
            <RefreshReading account={active ?? others[0] ?? null} now={now} />
          </div>
          <div className="list">
            {others.map((a) => (
              <AccountRow
                key={a.number}
                account={a}
                next={a.number === nextNumber}
                countFable={countFable}
                now={now}
                locked={locked}
                busy={props.switching === a.number ? "switching" : props.signingIn === a.number ? "signIn" : null}
                error={errorFor(a)}
                onOpen={() => actions.open(a.number)}
                onSwitch={() => actions.switchTo(a.number)}
                onSignIn={() => actions.signIn(a.number)}
              />
            ))}
            {others.length === 0 && (
              <div className="lonely">
                <p>With one account, you wait each time it runs out. A second one fills that gap.</p>
                <button type="button" className="btn p" disabled={locked} onClick={actions.add}>
                  <Icon name="plus" />
                  Add another account
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
