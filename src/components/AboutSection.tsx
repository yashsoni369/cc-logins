import { useEffect, useState, type ReactNode } from "react";

import { appVersion, dataLocations, openExternal, quitApp } from "@/lib/api";
import type { UseUpdateResult } from "@/lib/useUpdate";
import type { DataLocations } from "@/types";
import UpdateCheck from "./UpdateCheck";

const REPO_URL = "https://github.com/yashsoni369/cc-logins";
/** Attribution targets. Only the Apex36 site is tagged: GitHub drops the parameter. */
const MAKER_URL = "https://github.com/yashsoni369";
const APEX_URL = "https://apex36tech.com/?utm_source=cc-logins";
const ISSUE_URL = `${REPO_URL}/issues/new/choose`;

const releaseNotesUrl = (version: string | null) => (version ? `${REPO_URL}/releases/tag/v${version}` : `${REPO_URL}/releases`);

/** What this build is, where it keeps your files, and the way out. */
export default function AboutSection({ update }: { update: UseUpdateResult }) {
  /** `undefined` while reading; `null` once known to be unavailable. */
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  const [locations, setLocations] = useState<DataLocations | null | undefined>(undefined);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [quitError, setQuitError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void appVersion().then((v) => mounted && setVersion(v));
    dataLocations()
      .then((result) => mounted && setLocations(result.data))
      .catch(() => mounted && setLocations(null));
    return () => {
      mounted = false;
    };
  }, []);

  // In the real browser: a plain link would replace the app's own window.
  const open = (url: string) => {
    setLinkError(null);
    openExternal(url).catch(() => setLinkError(`Couldn't open ${url}. Copy it into your browser instead.`));
  };
  const link = (url: string, label: ReactNode, className = "link") => (
    <a
      className={className}
      href={url}
      onClick={(e) => {
        e.preventDefault();
        open(url);
      }}
    >
      {label}
    </a>
  );
  const quit = () => {
    setQuitError(null);
    quitApp().catch(() => setQuitError("Couldn't quit CC Logins. Try again, or close it from your computer's task manager."));
  };

  return (
    <section className="sec" id="set-about">
      <h2>About</h2>
      <UpdateCheck update={update} version={version} />
      <div className="row wrap">
        {link(releaseNotesUrl(version ?? null), "What's new", "btn q")}
        {link(ISSUE_URL, "Report a problem", "btn q")}
        {link(REPO_URL, "See the code", "btn q")}
        <span className="sp" />
        <button type="button" className="btn bad" onClick={quit}>
          Quit CC Logins
        </button>
      </div>
      {(linkError ?? quitError) && (
        <p className="err" role="alert" style={{ marginTop: 8 }}>
          {linkError ?? quitError}
        </p>
      )}
      <p className="s m" style={{ margin: "10px 0 14px" }}>
        Quitting also stops the notch and switching for you. Made by {link(MAKER_URL, "Yash Soni")}, founder of {link(APEX_URL, "Apex36 Technologies")}.
      </p>
      <details>
        <summary>Files, credits and safety</summary>
        <dl className="paths">
          {locations ? (
            <>
              <div>
                <dt>Your sign-ins</dt>
                <dd className="mono">{locations.accountVault}</dd>
              </div>
              <div>
                <dt>Settings and history</dt>
                <dd className="mono">{locations.dataDir}</dd>
              </div>
              <div>
                <dt>Log file</dt>
                <dd className="mono">{locations.logFile}</dd>
              </div>
            </>
          ) : (
            <div>
              <dt>Files</dt>
              <dd>{locations === undefined ? "Reading…" : "Only the desktop app can show where its files are."}</dd>
            </div>
          )}
          <div>
            <dt>Safety</dt>
            <dd>
              The app isn't signed yet, so Windows and macOS warn about it when you first install it. Updates are signed, and each one is checked before it runs.
            </dd>
          </div>
          <div>
            <dt>Credits</dt>
            <dd>
              Free to use under the MIT licence. Parts of the sign-in, file, locking and usage code come from work by Onur Cetinkol, also MIT. The font is Mona
              Sans, under the SIL Open Font License 1.1.
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}
