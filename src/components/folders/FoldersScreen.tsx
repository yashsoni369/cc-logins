import { useState } from "react";

import { useNow } from "@/lib/time";
import { useFolders } from "@/lib/useFolders";
import { ago, ageSeconds } from "@/lib/words";
import { displayName, isApiAccount, type Account, type Folder } from "@/types";
import Icon from "../Icon";
import { LoadingPane } from "../Loading";

type Sort = "used" | "name";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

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

  const { folders, missing, canLink, linkProblem } = scan;
  const open = folders.filter((f) => f.openChats > 0).length;
  const wanted = query.trim().toLowerCase();
  const rows = folders.filter((f) => f.place.toLowerCase().includes(wanted) || f.path.toLowerCase().includes(wanted));
  // The scan already comes with open folders first, then the latest used.
  if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));

  const active = accounts.find((a) => a.active);
  const inUse = active ? displayName(active) : null;
  const linked = rows.filter((f) => f.linkedAccount !== null);
  const others = rows.filter((f) => f.linkedAccount === null);
  const linkedCount = folders.filter((f) => f.linkedAccount !== null).length;
  const count = (shown: number, all: number) => (wanted ? `${shown} of ${all}` : all);

  const link = (path: string, account: number | null) => {
    setPending(path);
    setError(null);
    onLink(path, account)
      .then(rescan)
      .catch((err: unknown) => setError({ path, message: err instanceof Error ? err.message : "Couldn't change that folder." }))
      .finally(() => setPending(null));
  };

  const age = at === null ? null : Math.max(0, (now - at) / 1000);
  const read = failed ? "Couldn't check" : age === null ? "Check now" : ago(age);
  const noneToPick =
    canLink && accounts.length > 0 && accounts.every((a) => whyNot(a) !== "") &&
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
              : `Found automatically on this computer. ${linkedCount > 0 ? "The ones that aren't linked" : "They all"} use ${inUse ?? "the account that is signed in"}.`}
          </p>
        </div>
      </div>

      <div className="fbar">
        {rows.length > 0 && <h2>{!canLink ? "Your folders" : linked.length > 0 ? "Linked" : "Not linked"}</h2>}
        {rows.length > 0 && <span className="m">{linked.length > 0 ? count(linked.length, linkedCount) : count(others.length, folders.length - linkedCount)}</span>}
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
      {linkProblem && (
        <p className="note" role="alert">
          {linkProblem}
        </p>
      )}
      {linked.length > 0 && table(linked)}
      {linked.length > 0 && <p className="s m fnote">Open a new terminal and start Claude in the folder. Chats that are already open keep the account they started with.</p>}
      {linked.length > 0 && others.length > 0 && (
        <div className="fbar">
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

interface RowProps {
  folder: Folder;
  now: number;
  canLink: boolean;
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

function Row({ folder, now, canLink, accounts, inUse, locked, busy, error, onLink }: RowProps) {
  const age = ageSeconds(folder.lastUsed ?? undefined, now);
  const linked = folder.linkedAccount;
  const linkedTo = accounts.find((a) => a.number === linked);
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
          <span className="flink">
            <span className="pick">
              <select
                aria-label={`Account for ${folder.name}`}
                title={linkedTo ? displayName(linkedTo) : undefined}
                value={linked ?? ""}
                disabled={locked}
                onChange={(e) => onLink(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">{inUse ? `In use: ${inUse}` : "The account in use"}</option>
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
          {error && <p className="err" role="alert">{error}</p>}
        </td>
      )}
      <td>{folder.openChats > 0 ? <span className="pill">{plural(folder.openChats, "chat", "chats")}</span> : <span className="m">–</span>}</td>
      <td className={folder.recentChats ? undefined : "m"}>{folder.recentChats}</td>
      <td className={age === null ? "m" : undefined}>{age === null ? "Not known" : ago(age)}</td>
    </tr>
  );
}
