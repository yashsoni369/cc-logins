import { Fragment, useState } from "react";

import { useClockFormat } from "@/lib/clockFormat";
import { planLimits, signInOf } from "@/lib/limits";
import { useNow, type ClockFormat } from "@/lib/time";
import { useFolders } from "@/lib/useFolders";
import { ago, ageSeconds, OS_NAME, shortWhen } from "@/lib/words";
import { displayName, isApiAccount, type Account, type Folder, type StuckChats } from "@/types";
import Icon from "../Icon";
import InfoCard from "../InfoCard";
import { LoadingPane } from "../Loading";
import { useToast } from "../ui/ToastRegion";

type Sort = "used" | "name";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const isLinked = (folder: Folder) => folder.linkedAccount !== null || folder.follows !== null;
const staying = (folder: Folder) => folder.stuck.reduce((sum, chats) => sum + chats.count, 0);
const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

interface FoldersScreenProps {
  accounts: Account[];
  /** Another change is under way: they all share one lock. */
  locked: boolean;
  /** Link a folder to an account, or (`null`) unlink it. Rejects with a readable Error. */
  onLink: (path: string, account: number | null) => Promise<void>;
  /** WSL keeps its own chats, which are not read here. */
  hasWsl: boolean;
}

/** Every folder Claude Code is used in on this computer, found without asking. */
export default function FoldersScreen({ accounts, locked, onLink, hasWsl }: FoldersScreenProps) {
  const now = useNow();
  const { scan, at, scanning, failed, rescan } = useFolders();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("used");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ path: string; message: string } | null>(null);

  if (!scan) {
    if (!failed) return <LoadingPane label="Looking for your folders" />;
    return (
      <div className="top">
        <div>
          <h1>Can&apos;t look for your folders</h1>
          <p>Something went wrong while reading Claude Code&apos;s chats.</p>
        </div>
        <div className="row">
          <button type="button" className="btn p" onClick={rescan} disabled={scanning}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const { folders, missing, canLink, linkProblem, blocked, launcher, needsNewTerminal } = scan;
  const open = folders.filter((f) => f.openChats > 0).length;
  const wanted = query.trim().toLowerCase();
  const rows = folders.filter((f) => f.place.toLowerCase().includes(wanted) || f.path.toLowerCase().includes(wanted));
  // The scan already comes with open folders first, then the latest used.
  if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));

  const active = accounts.find((a) => a.active);
  const inUse = active ? displayName(active) : null;
  const linked = rows.filter(isLinked);
  const others = rows.filter((f) => !isLinked(f));
  const linkedCount = folders.filter(isLinked).length;
  const count = (shown: number, all: number) => (wanted ? `${shown} of ${all}` : all);

  const link = (path: string, account: number | null) => {
    setPending(path);
    setError(null);
    onLink(path, account)
      .then(async () => {
        const before = folders.find((f) => f.path === path);
        const after = (await rescan())?.folders;
        const folder = after?.find((f) => f.path === path);
        if (!before || !folder) return;
        const number = folder.linkedAccount ?? after?.find((f) => f.path === folder.follows)?.linkedAccount;
        const uses = accounts.find((a) => a.number === number);
        const current = inUse ?? "the account in use";
        const done = whatHappened(before, folder, uses ? displayName(uses) : current);
        const next = whatToDo(folder, needsNewTerminal, current);
        // With something to do in it, it stays long enough to read twice.
        toast.show(next ? { message: `${done} ${next}`, duration: 20_000 } : { message: done });
      })
      .catch((err: unknown) => setError({ path, message: err instanceof Error ? err.message : "Couldn't change that folder." }))
      .finally(() => setPending(null));
  };

  const age = at === null ? null : Math.max(0, (now - at) / 1000);
  const read = failed ? "Couldn't check" : age === null ? "Check now" : ago(age);
  const noneToPick =
    canLink && !blocked && accounts.length > 0 && accounts.every((a) => whyNot(a) !== "") &&
    (accounts.length === 1 && active
      ? "To give a folder its own account, add a second account first: the only one here is in use everywhere."
      : "None of your accounts can be linked right now: the one in use and API keys can't.");
  const notes = [
    missing > 0 && `${plural(missing, "folder that isn't", "folders that aren't")} on this computer any more ${missing === 1 ? "is" : "are"} left out.`,
    hasWsl && "Folders inside WSL aren't listed.",
  ].filter(Boolean);

  const header = (id: Sort, label: string) => (
    <th scope="col" className={id === "used" ? "fw-used" : undefined} aria-sort={sort === id ? (id === "name" ? "ascending" : "descending") : undefined}>
      <button type="button" onClick={() => setSort(id)}>
        {label}
        {sort === id && <Icon name="down" />}
      </button>
    </th>
  );

  const table = (list: Folder[]) => (
    <table className="ft">
      <thead>
        <tr>
          {header("name", "Folder")}
          {canLink && <th scope="col" className="fw-account">Account</th>}
          <th scope="col" className="fw-open">Open now</th>
          <th scope="col" className="fw-chats">Chats, 7 days</th>
          {header("used", "Last used")}
        </tr>
      </thead>
      <tbody>
        {list.map((folder) => (
          <Row
            key={folder.path}
            folder={folder}
            now={now}
            canLink={canLink}
            blocked={blocked !== undefined}
            launcher={launcher}
            parent={folders.find((f) => f.path === folder.follows)}
            accounts={accounts}
            inUse={inUse}
            locked={locked || pending !== null}
            busy={pending === folder.path}
            error={error?.path === folder.path ? error.message : null}
            onLink={(account) => link(folder.path, account)}
          />
        ))}
      </tbody>
    </table>
  );

  return (
    <>
      <div className="top">
        <div>
          <h1>{folders.length === 0 ? "No folders yet" : open > 0 ? `Claude is open in ${plural(open, "folder", "folders")}` : `You use Claude in ${plural(folders.length, "folder", "folders")}`}</h1>
          <p>
            {folders.length === 0
              ? "Use Claude Code in any folder and it shows up here by itself."
              : `Found automatically on this computer.${blocked ? "" : ` ${linkedCount > 0 ? "The ones that aren't linked" : "They all"} use ${inUse ?? "the account that is signed in"}.`}`}
          </p>
        </div>
      </div>

      <div className="fbar">
        {rows.length > 0 && <h2>{!canLink ? "Your folders" : linked.length > 0 ? "Linked" : "Not linked"}</h2>}
        {rows.length > 0 && <span className="m">{linked.length > 0 ? count(linked.length, linkedCount) : count(others.length, folders.length - linkedCount)}</span>}
        {canLink && !blocked && rows.length > 0 && <HowLinksWork hasWsl={hasWsl} />}
        <span className="sp" />
        <button type="button" className="btn q s" onClick={rescan} disabled={scanning} aria-label={scanning ? "Checking" : `Look for folders again. Last checked: ${read}`}>
          <Icon name="refresh" className={scanning ? "spin" : undefined} />
          {read}
        </button>
        {folders.length > 0 && (
          <label className="find">
            <Icon name="search" />
            <input type="text" placeholder="Find a folder" aria-label="Find a folder" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        )}
      </div>

      {noneToPick && folders.length > 0 && <p className="s m fnote">{noneToPick}</p>}
      {canLink && (blocked ?? linkProblem) && (
        <p className="note" role="alert">
          {blocked && <b>Linking is off. </b>}
          {blocked ?? linkProblem}
        </p>
      )}
      {linked.length > 0 && table(linked)}
      {linked.length > 0 && others.length > 0 && (
        <div className="fbar fnext">
          <h2>Not linked</h2>
          <span className="m">{count(others.length, folders.length - linkedCount)}</span>
        </div>
      )}
      {others.length > 0 && table(others)}
      {folders.length > 0 && rows.length === 0 && <p className="fnone">No folder matches &ldquo;{query.trim()}&rdquo;.</p>}
      {notes.length > 0 && <p className="s m fnote">{notes.join(" ")}</p>}
    </>
  );
}

/** Said right after a change. After an unlink, chats that had stayed behind use the right account already. */
function whatHappened(before: Folder, folder: Folder, account: string): string {
  const stay = staying(folder);
  const move = folder.openChats - stay - (isLinked(folder) ? 0 : staying(before));
  const parts = [
    move > 0 && `${plural(move, "open chat changes", "open chats change")} with the next message`,
    stay > 0 && (move > 0 ? `${stay} won't` : `${plural(stay, "open chat won't change", "open chats won't change")}`),
  ].filter(Boolean);
  return `${folder.name} now uses ${account}.${parts.length > 0 ? ` ${parts.join(", ")}.` : ""}`;
}

/** What is left to do after a link, or nothing. A terminal reads links when it opens, so one from before the first link never does. */
function whatToDo(folder: Folder, needsNewTerminal: boolean, inUse: string): string {
  if (!isLinked(folder)) return "";
  const older = folder.stuck.find((chats) => chats.why === "older")?.count ?? 0;
  if (older > 0) {
    const which = older < staying(folder) ? `${older} of them` : older === 1 ? "it" : "them";
    return `Close ${which} and run claude --continue in a new terminal.`;
  }
  return needsNewTerminal ? `Open a new terminal to use it. The ones open now stay on ${inUse}.` : "";
}

function HowLinksWork({ hasWsl }: { hasWsl: boolean }) {
  return (
    <InfoCard text="How links work">
      <h3>How a linked folder works</h3>
      <ul>
        <li>Open chats change account with your next message. Subfolders and git copies change too.</li>
        <li>Its account is kept for linked folders. Auto-switch leaves it alone, so when it runs out, chats there wait for the reset.</li>
        <li>The first message after a change uses more of the limit, because the new account reads the whole chat again.</li>
        <li>MCP servers you sign in to ask once more for each linked account.</li>
      </ul>
      <h3>What doesn&apos;t follow a link</h3>
      <ul>
        <li>Chats opened before your first link{OS_NAME === "Windows" ? "" : ", or in a terminal from before it"}. Open them again in a new terminal.</li>
        <li>Apps that start their own Claude, like the VS Code panel. A terminal inside VS Code does follow.</li>
        <li>Background agents. They finish on the account they started with, and &ldquo;claude agents&rdquo; lists them per account.</li>
        {hasWsl && <li>Claude inside WSL.</li>}
      </ul>
      <p className="s m">If this happens in one of your folders, you&apos;ll see it next to that folder.</p>
    </InfoCard>
  );
}

/** One reason why open chats stay behind, and what to do about it. */
function StuckReason({ chats, inUse, account, launcher }: { chats: StuckChats; inUse: string; account: string; launcher?: string }) {
  const { why, count } = chats;
  const them = count === 1 ? "it" : "them";
  const use = count === 1 ? "It uses" : "They use";
  if (why === "agent") {
    return (
      <p>
        <b>{plural(count, "background agent", "background agents")}.</b> {count === 1 ? "It finishes on the account it" : "They finish on the account they"} started with. New ones use {account}.
      </p>
    );
  }
  if (why === "older") {
    return (
      <p>
        <b>{count} opened before you linked folders,</b> or in an older terminal. {use} {inUse}. Close {them} and run <code>claude --continue</code> once in a new terminal. After that {count === 1 ? "it follows" : "they follow"} every change.
      </p>
    );
  }
  if (why === "orca" && launcher) {
    return (
      <div>
        <p>
          <b>{count} opened by Orca,</b> which starts its own Claude. {use} {inUse}. In Orca, open Settings, Agents, Claude and paste this as the Command. Then open the chat again.
        </p>
        <CopyLine text={launcher} />
      </div>
    );
  }
  const app = { vsCode: "in the VS Code panel", desktop: "in Claude Desktop", orca: "in an Orca chat", otherApp: "opened by another app" }[why];
  return (
    <p>
      <b>{count} {app}.</b> It starts its own Claude, which uses {inUse}. Run <code>claude</code> in a terminal instead{why === "vsCode" ? ", also inside VS Code" : ""}.
    </p>
  );
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2_000);
  };
  return (
    <div className="copy">
      <code>
        {text.split("/").map((part, i) => (
          <Fragment key={i}>
            {i > 0 && "/"}
            <wbr />
            {part}
          </Fragment>
        ))}
      </code>
      <button type="button" className="btn q s" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Until when the linked account has nothing left, or null while it still has room. A model's own limit stops only that model. */
function usedUpUntil(account: Account, clock: ClockFormat, now: number): string | null {
  const resets = planLimits(account)
    .filter((limit) => limit.kind !== "model" && limit.used !== null && limit.used >= 100)
    .map((limit) => Date.parse(limit.resetsAt ?? ""))
    .filter((at) => at > now);
  return resets.length > 0 ? shortWhen(Math.max(...resets), clock, now) : null;
}

interface RowProps {
  folder: Folder;
  now: number;
  canLink: boolean;
  /** No folder can be linked on this computer. */
  blocked: boolean;
  launcher?: string;
  /** The linked folder this one is in. */
  parent?: Folder;
  accounts: Account[];
  inUse: string | null;
  locked: boolean;
  busy: boolean;
  error: string | null;
  onLink: (account: number | null) => void;
}

/** Why an account can't be picked for a folder, or nothing. */
function whyNot(account: Account): string {
  if (isApiAccount(account)) return " (API key)";
  return account.active ? " (in use now)" : "";
}

function Row({ folder, now, canLink, blocked, launcher, parent, accounts, inUse, locked, busy, error, onLink }: RowProps) {
  const clock = useClockFormat();
  const age = ageSeconds(folder.lastUsed ?? undefined, now);
  const linked = folder.linkedAccount;
  const linkedTo = accounts.find((a) => a.number === linked);
  const uses = accounts.find((a) => a.number === (linked ?? parent?.linkedAccount));
  const account = uses ? displayName(uses) : "the linked account";
  const current = inUse ?? "the account in use";
  const stay = blocked || folder.hasKey || !isLinked(folder) ? 0 : staying(folder);
  const until = linkedTo && !blocked ? usedUpUntil(linkedTo, clock, now) : null;
  const signedOut = linkedTo && !blocked && signInOf(linkedTo, now).kind === "ended";
  const follows = folder.follows === null ? null : `Same as ${parent?.name ?? lastPart(folder.follows)}`;
  const unlinked = blocked ? "Linking is off" : folder.hasKey ? "Uses an API key" : (follows ?? (inUse ? `In use: ${inUse}` : "The account in use"));
  return (
    <tr>
      <td>
        <span className="fo">
          <span className="fic">
            <Icon name="folder" />
          </span>
          <span className="ft-name" title={folder.path}>
            <b>{folder.name}</b>
            <span className="s m">
              {folder.place}
              {folder.gone && ", not found: moved, renamed or deleted"}
              {folder.copies > 0 && `, and ${plural(folder.copies, "git copy", "git copies")}`}
            </span>
          </span>
        </span>
      </td>
      {canLink && (
        <td>
          <span className={linked === null ? "flink wide" : "flink"}>
            <span className="pick">
              <select
                aria-label={`Account for ${folder.name}`}
                title={linkedTo ? displayName(linkedTo) : unlinked}
                value={linked ?? ""}
                disabled={locked || blocked || folder.hasKey}
                onChange={(e) => onLink(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">{unlinked}</option>
                {accounts.map((a) => (
                  <option key={a.number} value={a.number} disabled={whyNot(a) !== ""}>
                    {displayName(a) + whyNot(a)}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </span>
            {linked !== null && (
              <button type="button" className="btn q s" disabled={locked} onClick={() => onLink(null)} aria-label={`Unlink ${folder.name}`}>
                {busy ? "Wait" : "Unlink"}
              </button>
            )}
          </span>
          {folder.hasKey && !blocked && (
            <InfoCard text={linked === null ? "Can't be linked" : "Link has no effect"} about={`${folder.name} has its own API key`}>
              <h3>This folder has its own API key</h3>
              <p>
                Claude uses that key before any link, so linking is off here. To use an account, take the key out of its <code>.claude/settings.json</code> or <code>settings.local.json</code>.
              </p>
            </InfoCard>
          )}
          {signedOut && (
            <InfoCard warn text="Signed out" about={`${account}, linked to ${folder.name}`}>
              <h3>{account} is signed out</h3>
              <p>Claude can&apos;t answer in this folder until you sign in again. Do that on Home, or pick another account here.</p>
            </InfoCard>
          )}
          {until && !signedOut && (
            <InfoCard warn text={`Used up until ${until}`} about={`${account}, linked to ${folder.name}`}>
              <h3>{account} is used up until {until}</h3>
              <p>Chats here wait until then. Auto-switch doesn&apos;t step in for linked folders.</p>
              <p>To go on now, pick another account here, or unlink the folder to use {current}.</p>
            </InfoCard>
          )}
          {error && <p className="err" role="alert">{error}</p>}
        </td>
      )}
      <td>
        {folder.openChats > 0 ? <span className="pill">{plural(folder.openChats, "chat", "chats")}</span> : <span className="m">–</span>}
        {stay > 0 && (
          <InfoCard warn text={`${stay} won't follow`} about={`${plural(stay, "chat", "chats")} in ${folder.name}`}>
            <h3>{folder.openChats === 1 ? "This chat doesn't" : stay === folder.openChats ? `These ${stay} chats don't` : `${stay} of ${folder.openChats} open chats ${stay === 1 ? "doesn't" : "don't"}`} follow the link</h3>
            {folder.stuck.map((chats) => (
              <StuckReason key={chats.why} chats={chats} inUse={current} account={account} launcher={launcher} />
            ))}
          </InfoCard>
        )}
      </td>
      <td className={folder.recentChats ? undefined : "m"}>{folder.recentChats}</td>
      <td className={age === null ? "m" : undefined}>{age === null ? "Not known" : ago(age)}</td>
    </tr>
  );
}
