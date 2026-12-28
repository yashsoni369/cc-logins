import { useState } from "react";

import { removeLinks } from "@/lib/api";
import { useFolders } from "@/lib/useFolders";

/** Puts the computer back as it was before folders were linked. A Mac has no uninstaller to do it. */
export default function RemoveLinks() {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const { scan } = useFolders();
  const agents = scan?.agents ?? 0;

  const remove = async () => {
    setState("busy");
    setError(null);
    try {
      await removeLinks();
      setState("done");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't undo it. Try again.");
      setState("idle");
    }
  };

  return (
    <div className="st">
      <div>
        <b>Undo folder linking</b>
        <p>Unlinks every folder and takes away everything linking added to this computer. Open chats go back to the account in use. Do this before you delete the app; the Windows uninstaller does it for you.</p>
        {agents > 0 && (
          <p>
            <b>{agents === 1 ? "1 background agent is running." : `${agents} background agents are running.`}</b> Let {agents === 1 ? "it" : "them"} finish first, or {agents === 1 ? "it" : "they"} can lose {agents === 1 ? "its" : "their"} sign-in.
          </p>
        )}
        {scan?.launcher && <p>If you gave Orca our command, clear it there too, or Orca can&apos;t start Claude.</p>}
        {error && <p className="err" role="alert">{error}</p>}
      </div>
      <button type="button" className="btn q s" disabled={state !== "idle"} onClick={() => void remove()}>
        {state === "busy" ? "Undoing…" : state === "done" ? "Done" : "Undo"}
      </button>
    </div>
  );
}
