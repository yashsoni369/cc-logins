import { flushSync } from "react-dom";

/** WebKitGTK 2.50 crashes the whole app on a view transition (seen on Debian 12). */
const CRASHES = navigator.userAgent.includes("Linux");

/** Runs a state change as one smooth move, where the webview can and motion is wanted. */
export function withTransition(change: () => void): void {
  const still = document.hidden || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (CRASHES || still || typeof document.startViewTransition !== "function") return change();
  document.startViewTransition(() => flushSync(change));
}
