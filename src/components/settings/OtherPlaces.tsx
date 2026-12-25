import { ago } from "@/lib/words";
import type { Environment } from "@/types";

function describe(env: Environment): string {
  if (env.status === "asleep") {
    return `Asleep, so nothing is read there${env.lastSeenSeconds != null ? `. Last seen ${ago(env.lastSeenSeconds).toLowerCase()}` : ""}.`;
  }
  if (env.status === "ignored") return "Claude Code isn't installed there.";
  if (env.hasCredentials === false) return "Running, but Claude Code isn't signed in there.";
  if (env.kind === "native") return `${env.accounts.length === 1 ? "1 account" : `${env.accounts.length} accounts`}, managed here.`;
  return env.hasCredentials ? "Signed in there, with its own separate sign-in." : "Running.";
}

/** Each place keeps its own Claude Code sign-in. Waking one starts it up, so only a click does that. */
export default function OtherPlaces({
  environments,
  onWake,
  pending,
  error,
  locked,
}: {
  environments: Environment[];
  onWake: (envId: string) => void;
  pending: string | null;
  error: { envId: string; message: string } | null;
  locked: boolean;
}) {
  if (environments.length <= 1) return null;
  return (
    <>
      <div className="st">
        <div>
          <b>Other places Claude Code is installed</b>
          <p>Each has its own separate sign-in.</p>
        </div>
      </div>
      {environments.map((env) => (
        <div className="st" key={env.id} style={{ paddingLeft: 16 }}>
          <div>
            <b>{env.label}</b>
            <p>{describe(env)}</p>
            <p className="mono" style={{ overflowWrap: "anywhere" }}>
              {env.path}
            </p>
            {error?.envId === env.id && (
              <p className="err" role="alert">
                {error.message}
              </p>
            )}
          </div>
          {env.kind === "wsl" && env.status === "asleep" && (
            <button type="button" className="btn" disabled={locked || pending !== null} onClick={() => onWake(env.id)}>
              {pending === env.id ? "Waking…" : "Wake and check"}
            </button>
          )}
        </div>
      ))}
    </>
  );
}
