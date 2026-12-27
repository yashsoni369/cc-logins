import { useState, type FormEvent } from "react";

import { maskEmail, type CurrentLogin } from "@/types";
import Icon, { type IconName } from "./Icon";
import Dialog from "./ui/Dialog";
import WaterLoader from "./WaterLoader";

/** What the dialog shows. `wait` is a sign-in going on in its own window. */
export type AddStep = "pick" | "key" | "wait";

interface AddAccountDialogProps {
  step: AddStep | null;
  /** The account being signed in to again, or null when adding one. */
  renewing: string | null;
  /** `undefined` means nobody could tell, which reads as "maybe". */
  loginPresent: boolean | undefined;
  currentLogin?: CurrentLogin | null;
  pending: "current" | "token" | null;
  error: string | null;
  onStep: (step: AddStep) => void;
  onClose: () => void;
  /** Gives up on the sign-in in `wait`. */
  onCancelSignIn: () => void;
  onSignIn: () => void;
  onAddCurrent: () => void;
  /** Rejects when it failed, so the form stays open. */
  onAddToken: (token: string, email?: string, name?: string) => Promise<void>;
}

/** Add an account, or sign in to one again. */
export default function AddAccountDialog(props: AddAccountDialogProps) {
  const { step, renewing, loginPresent, currentLogin, pending, error, onClose } = props;
  const title = renewing ? `Sign in to ${renewing}` : "Add an account";

  const option = (icon: IconName, name: string, text: string, run: () => void) => (
    <button key={name} type="button" className="op" disabled={pending !== null} onClick={run}>
      <Icon name={icon} />
      <span>
        <b>{name}</b>
        <span className="s m">{text}</span>
      </span>
    </button>
  );
  const signIn = option("signin", "Sign in with Claude", "Opens a Claude window. The account you use now stays as it is.", props.onSignIn);
  const current = option(
    "pc",
    pending === "current" ? "Adding…" : "Use the sign-in already on this computer",
    currentLogin
      ? `Signed in as ${maskEmail(currentLogin.email)}. ${currentLogin.accountNumber === null ? "No new sign-in needed." : "Already in your list, this updates it."}`
      : loginPresent === true ? "Found in Claude Code. No new sign-in needed." : loginPresent === false ? "Claude Code isn't signed in here right now." : "Adds the account Claude Code uses now.",
    props.onAddCurrent,
  );

  return (
    <Dialog open={step !== null} onClose={onClose} label={title}>
      <div className="ask">
        <div className="row">
          <h2>{title}</h2>
          <span className="sp" />
          <button type="button" className="ib" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        {error && step !== "wait" && (
          <p className="note" role="alert">
            {error}
          </p>
        )}
        {step === "wait" ? (
          <>
            <p>Finish signing in in the window that just opened. This closes by itself when you're done.</p>
            <p className="s m">
              Browser didn&apos;t open? Press <code>c</code> in that window to copy the link. If the page shows a code, paste it there.
            </p>
            <div role="status" aria-label="Waiting for the sign-in">
              <WaterLoader />
            </div>
            <p className="s m">Something went wrong, or changed your mind? Cancel, then try again when you like. Nothing is added and nothing is lost.</p>
            <div className="row">
              <button type="button" className="btn q" onClick={onClose}>
                Hide this
              </button>
              <span className="sp" />
              <button type="button" className="btn" onClick={props.onCancelSignIn}>
                Cancel sign-in
              </button>
            </div>
          </>
        ) : step === "key" ? (
          <KeyForm pending={pending === "token"} onBack={() => props.onStep("pick")} onSubmit={props.onAddToken} />
        ) : renewing ? (
          <div className="row">
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <span className="sp" />
            <button type="button" className="btn p" onClick={props.onSignIn}>
              Try again
            </button>
          </div>
        ) : (
          <div className="ops">
            {loginPresent === true ? [current, signIn] : [signIn, current]}
            {option("key", "Paste a key or token", "For API keys and computers without a screen", () => props.onStep("key"))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function KeyForm({ pending, onBack, onSubmit }: { pending: boolean; onBack: () => void; onSubmit: AddAccountDialogProps["onAddToken"] }) {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = token.trim();
    if (!value) return;
    // Cleared at once: the token must not sit in memory longer than it takes to hand over.
    setToken("");
    onSubmit(value, email.trim() || undefined, name.trim() || undefined).catch(() => {});
  };

  return (
    <form className="ask" style={{ padding: 0 }} onSubmit={submit}>
      <div className="field">
        <label htmlFor="add-token">Key or token</label>
        <input
          id="add-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          placeholder="sk-ant-…"
          value={token}
          disabled={pending}
          aria-describedby="add-token-note"
          onChange={(e) => setToken(e.target.value)}
        />
        <p id="add-token-note" className="s m">
          {token.trim().startsWith("sk-ant-api") ? (
            "This is an API key. You pay for what you use, so it shows dollars and has no 5-hour or weekly limit."
          ) : (
            <>
              API keys show dollars. Tokens show what's left, like any other account. Make a token with <code>claude setup-token</code>.
            </>
          )}
        </p>
      </div>
      <div className="field">
        <label htmlFor="add-name">Name, if you like</label>
        <input id="add-name" type="text" autoComplete="off" maxLength={40} placeholder="Work" value={name} disabled={pending} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="add-email">Email, if you like</label>
        <input id="add-email" type="email" autoComplete="off" value={email} disabled={pending} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="row">
        <button type="button" className="btn" disabled={pending} onClick={onBack}>
          Back
        </button>
        <span className="sp" />
        <button type="submit" className="btn p" disabled={pending || token.trim() === ""}>
          {pending ? "Adding…" : "Add it"}
        </button>
      </div>
    </form>
  );
}
