import { flushSync } from "react-dom";

/** Runs a state change as one smooth move, where the webview can and motion is wanted. */
export function withTransition(change: () => void): void {
  const still = document.hidden || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (still || typeof document.startViewTransition !== "function") return change();
  document.startViewTransition(() => flushSync(change));
}
