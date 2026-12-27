/**
 * What a hover shows, 248 px wide: the account in use only, read-only. Its
 * small rings carry the big rings' shades, so it reads as the key to the tab.
 * While a switch counts down it opens by itself with the two answers to it.
 */

import Avatar from "@/components/notch/Avatar";
import WaterLoader from "@/components/WaterLoader";
import { Arc, ringColour } from "@/components/notch/Rings";
import type { NotchActions } from "@/components/notch/useNotchActions";
import type { NotchData } from "@/components/notch/useNotchData";
import { noticeFor } from "@/components/notch/notice";
import { accountColour } from "@/lib/accountColour";
import { ageText, bigLabel, bigText, DASH, describe, isMismatched, isSignedOut, isStale, moneyText, refillText, shown, type Face } from "@/lib/notchFace";
import { lastsText } from "@/lib/notchForecast";
import { refillTime } from "@/lib/words";
import { displayName, isApiAccount, maskEmail } from "@/types";

export interface QuickLookProps {
  data: NotchData;
  actions: NotchActions;
  secondsLeft: number | null;
  now: number;
  onExpand: () => void;
  onOpenAdd: () => void;
  onRetry: () => void;
  onSignIn: () => void;
}

function Reading({ index, left, fill, name, detail, value }: {
  index: number;
  left: number | null;
  fill: number | null;
  name: string;
  detail: string | null;
  value: string;
}) {
  return (
    <div className="nread" role="listitem">
      <svg width={22} height={22} viewBox="0 0 22 22" aria-hidden="true" focusable="false">
        <Arc centre={11} radius={9} width={3.4} fill={fill} colour={ringColour(index, left)} />
      </svg>
      <span className="grow">
        <b>{name}</b>
        {detail && <span className="sub">{detail}</span>}
      </span>
      <b>{value}</b>
    </div>
  );
}

/** `old`: the sign-in ended, so these are the last numbers seen and no refill can be promised. */
function Readings({ face, data, now, old }: { face: Face; data: NotchData; now: number; old: boolean }) {
  const { money } = face;
  return (
    <div className={`nreads${old ? " is-stale" : ""}`} role="list">
      {face.limits.map((limit, index) => (
        <Reading
          key={`${limit.key}:${limit.label}`}
          index={index}
          left={limit.left}
          fill={limit.left === null ? null : shown(limit.left, data.mode)}
          name={limit.label}
          detail={old ? null : limit.left === null ? "No usage data yet" : refillText(limit.window, data.clock, now)}
          value={limit.left === null ? DASH : `${shown(limit.left, data.mode)}%`}
        />
      ))}
      {money && (
        <Reading
          index={0}
          left={money.left}
          fill={money.left}
          name={money.source === "credits" ? "Credits" : money.prepaid ? "Prepaid" : "This month"}
          detail={
            money.of === null
              ? `Spent${money.estimated ? ", estimated" : ""}, no limit set`
              : `Left of ${moneyText(money.of, money.currency)}${money.source !== "credits" && !money.prepaid && refillTime(money.resetsAt, data.clock, now) ? `, until ${refillTime(money.resetsAt, data.clock, now)}` : ""}`
          }
          value={moneyText(money.amount, money.currency)}
        />
      )}
    </div>
  );
}

export function Drain({ secondsLeft, total }: { secondsLeft: number; total: number }) {
  return (
    <div className="ndrain" aria-hidden="true">
      <i style={{ width: `${Math.min(100, (secondsLeft / Math.max(1, total, secondsLeft)) * 100)}%` }} />
    </div>
  );
}

export default function QuickLook({ data, actions, secondsLeft, now, onExpand, onOpenAdd, onRetry, onSignIn }: QuickLookProps) {
  const { active, face, next } = data;
  if (data.state !== "ready" || !active || !face) {
    const [title, text, label, act] =
      data.state === "loading"
        ? ["Reading your accounts", "This takes a few seconds.", null, onExpand]
        : data.state === "empty"
          ? ["No accounts yet", "Add one and it shows up here.", "Open CC Logins", onOpenAdd]
          : data.state === "failed"
            ? ["Can't load your accounts", "They are safe. Try again in a moment.", "Try again", onRetry]
            : data.unlisted
              ? ["Not in your list yet", `Claude Code uses ${maskEmail(data.unlisted)}.`, "Open CC Logins", onOpenAdd]
              : ["No account is in use", "Pick one to switch to.", "See all accounts", onExpand];
    return (
      <div className="nlook" role={data.state === "loading" ? "status" : undefined}>
        {data.state === "loading" && <WaterLoader />}
        <b className="nhead">{title}</b>
        <p className="sub">{text}</p>
        {label && (
          <button type="button" className="nbtn" onClick={act}>
            {label}
          </button>
        )}
      </div>
    );
  }

  const kind = isApiAccount(active) ? "API key" : face.money?.source === "enterprise" ? "Company" : null;
  const notice = noticeFor(data, now);
  const signedOut = isSignedOut(active) || isMismatched(active);
  const age = signedOut ? ageText(active) : null;
  const label = signedOut && face.by ? (face.by.kind === "limit" ? `${data.mode},` : "") : bigLabel(face, data.mode);
  const seen = signedOut && face.by ? `last seen${age ? ` ${age} ago` : ""}` : "";
  const target = data.phase?.kind === "warning" ? data.phase.to : null;

  return (
    <div className={`nlook k${accountColour(active)}`} onClick={onExpand}>
      <div className="nrow">
        <Avatar account={active} small />
        <b className="cut" title={displayName(active)}>{displayName(active)}</b>
        {kind && <span className="npill at-end">{kind}</span>}
      </div>
      {actions.error && <p className="nerr" role="alert">{actions.error}</p>}
      {target !== null && secondsLeft !== null ? (
        <>
          <b className="nhead" role="status" aria-live="off">
            {next ? displayName(next) : `Account ${target}`} takes over{" "}
            <span className="nw">{secondsLeft === 0 ? "now" : `in ${secondsLeft}s`}</span>
          </b>
          <Drain secondsLeft={secondsLeft} total={data.graceSeconds} />
          <button
            type="button"
            className="nbtn p"
            disabled={actions.pending !== null}
            onClick={(event) => {
              event.stopPropagation();
              actions.switchTo(target);
            }}
          >
            {actions.pending !== null ? "Switching" : "Switch now"}
          </button>
          <button
            type="button"
            className="nbtn"
            onClick={(event) => {
              event.stopPropagation();
              actions.stay();
            }}
          >
            Stay for 1 hour
          </button>
        </>
      ) : (
        <>
          <div className={data.outdated || isStale(active) || signedOut ? "is-stale" : undefined} aria-label={`${describe(active, face, data.mode)}${signedOut ? `, ${bigText(face, data.mode)} ${label} ${seen}` : ""}`} role="img">
            <span className="nbig">{bigText(face, data.mode)}</span> {label} <span className="nw">{seen}</span>
          </div>
          {notice && (notice.title || notice.text) ? (
            <p className={`sub${notice.tone ? ` ${notice.tone}` : ""}`}>{notice.title ?? notice.text}</p>
          ) : (
            <p className="sub">
              {lastsText({
                account: active,
                face,
                samples: data.samples,
                pace: data,
                auto: data.auto,
                floor: data.floor,
                next: next ? displayName(next) : null,
                mode: data.mode,
                clock: data.clock,
                now,
              })}
            </p>
          )}
          {(face.limits.length > 0 || face.money) && <Readings face={face} data={data} now={now} old={signedOut} />}
          {signedOut && (
            <button
              type="button"
              className="nbtn p"
              onClick={(event) => {
                event.stopPropagation();
                onSignIn();
              }}
            >
              Sign in
            </button>
          )}
          <button type="button" className="nbtn" onClick={onExpand}>
            See all accounts
          </button>
        </>
      )}
    </div>
  );
}
