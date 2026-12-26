import { useState } from "react";

import { useNow } from "@/lib/time";
import { useFolders } from "@/lib/useFolders";
import { ago, ageSeconds } from "@/lib/words";
import type { Folder } from "@/types";
import Icon from "../Icon";
import { LoadingPane } from "../Loading";

type Sort = "used" | "name";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface FoldersScreenProps {
  /** Name of the account in use, which every folder follows. */
  inUse: string | null;
  /** WSL keeps its own chats, which are not read here. */
  hasWsl: boolean;
}

/** Every folder Claude Code is used in on this computer, found without asking. */
export default function FoldersScreen({ inUse, hasWsl }: FoldersScreenProps) {
  const now = useNow();
  const { scan, at, scanning, failed, rescan } = useFolders();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("used");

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

  const { folders, missing } = scan;
  const open = folders.filter((f) => f.openChats > 0).length;
  const wanted = query.trim().toLowerCase();
  const rows = folders.filter((f) => f.place.toLowerCase().includes(wanted) || f.path.toLowerCase().includes(wanted));
  // The scan already comes with open folders first, then the latest used.
  if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));

  const age = at === null ? null : Math.max(0, (now - at) / 1000);
  const read = failed ? "Couldn't check" : age === null ? "Check now" : ago(age);
  const notes = [
    missing > 0 && `${plural(missing, "folder that isn't", "folders that aren't")} on this computer any more ${missing === 1 ? "is" : "are"} left out.`,
    hasWsl && "Folders inside WSL aren't listed.",
  ].filter(Boolean);

  const header = (id: Sort, label: string) => (
    <th scope="col" aria-sort={sort === id ? (id === "name" ? "ascending" : "descending") : undefined}>
      <button type="button" onClick={() => setSort(id)}>
        {label}
        {sort === id && <Icon name="down" />}
      </button>
    </th>
  );

  return (
    <>
      <div className="top">
        <div>
          <h1>{folders.length === 0 ? "No folders yet" : open > 0 ? `Claude is open in ${plural(open, "folder", "folders")}` : `You use Claude in ${plural(folders.length, "folder", "folders")}`}</h1>
          <p>
            {folders.length === 0
              ? "Use Claude Code in any folder and it shows up here by itself."
              : `Found automatically on this computer. They all use ${inUse ?? "the account that is signed in"}.`}
          </p>
        </div>
      </div>

      <div className="fbar">
        {folders.length > 0 && <h2>Not linked</h2>}
        {folders.length > 0 && <span className="m">{wanted ? `${rows.length} of ${folders.length}` : folders.length}</span>}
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

      {rows.length > 0 && (
        <table className="ft">
          <thead>
            <tr>
              {header("name", "Folder")}
              <th scope="col">Open now</th>
              <th scope="col">Chats, last 7 days</th>
              {header("used", "Last used")}
            </tr>
          </thead>
          <tbody>
            {rows.map((folder) => (
              <Row key={folder.path} folder={folder} now={now} />
            ))}
          </tbody>
        </table>
      )}
      {folders.length > 0 && rows.length === 0 && <p className="fnone">No folder matches &ldquo;{query.trim()}&rdquo;.</p>}
      {notes.length > 0 && <p className="s m fnote">{notes.join(" ")}</p>}
    </>
  );
}

function Row({ folder, now }: { folder: Folder; now: number }) {
  const age = ageSeconds(folder.lastUsed ?? undefined, now);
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
              {folder.copies > 0 && `, and ${plural(folder.copies, "git copy", "git copies")}`}
            </span>
          </span>
        </span>
      </td>
      <td>{folder.openChats > 0 ? <span className="pill">{plural(folder.openChats, "chat", "chats")}</span> : <span className="m">–</span>}</td>
      <td className={folder.recentChats ? undefined : "m"}>{folder.recentChats}</td>
      <td className={age === null ? "m" : undefined}>{age === null ? "Not known" : ago(age)}</td>
    </tr>
  );
}
