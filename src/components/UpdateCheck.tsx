import type { DownloadProgress } from "@/lib/updater";
import type { UseUpdateResult } from "@/lib/useUpdate";

/** The install button belongs on screen, not below a wall of notes. */
const NOTE_LIMIT = 5;

const percent = ({ downloaded, total }: DownloadProgress) => (total ? Math.min(100, Math.round((downloaded / total) * 100)) : null);

/** The version, and whatever there is to know about a newer one. The check itself is owned by `App`. */
export default function UpdateCheck({ update, version }: { update: UseUpdateResult; version: string | null | undefined }) {
  const { status, checking, install, blocked } = update;
  const available = status?.kind === "available" ? status : null;
  const installing = install.kind === "installing" ? percent(install.progress) : undefined;

  return (
    <div className="st">
      <div>
        <b>CC Logins {version ?? (version === null ? "" : "…")}</b>
        <p>Your sign-ins stay on this computer. They are only handed to the official Claude Code app.</p>
        <div role="status">
          {status?.kind === "current" && <p>You have the latest version.</p>}
          {status?.kind === "unsupported" && <p>Only the desktop app can check for updates.</p>}
          {status?.kind === "failed" && <p className="err">Couldn't check: {status.message}</p>}
          {available && installing === undefined && <p>Version {available.version} is ready. CC Logins restarts once it is installed.</p>}
          {installing !== undefined && (
            <p>Installing{installing === null ? "" : `, ${installing}%`}. CC Logins restarts by itself.</p>
          )}
          {install.kind === "failed" && <p className="err">Couldn't install: {install.message}. You can download it from the "What's new" page instead.</p>}
        </div>
        {typeof installing === "number" && (
          <div className="bar" aria-hidden="true">
            <i style={{ width: `${installing}%` }} />
          </div>
        )}
        {available && installing === undefined && (
          <>
            {available.highlights.length > 0 && (
              <ul className="news">
                {available.highlights.slice(0, NOTE_LIMIT).map((line) => (
                  <li key={line}>{line}</li>
                ))}
                {available.highlights.length > NOTE_LIMIT && <li>And {available.highlights.length - NOTE_LIMIT} more, under "What's new".</li>}
              </ul>
            )}
            {/* Restarting in the middle of a switch would cut it off. */}
            {blocked && <p>{blocked}</p>}
          </>
        )}
      </div>
      {available && !blocked && installing === undefined ? (
        <button type="button" className="btn p" onClick={() => void update.startInstall()}>
          Install {available.version}
        </button>
      ) : (
        <button type="button" className="btn" disabled={checking || installing !== undefined} onClick={() => void update.check()}>
          {checking ? "Checking…" : "Check for updates"}
        </button>
      )}
    </div>
  );
}
