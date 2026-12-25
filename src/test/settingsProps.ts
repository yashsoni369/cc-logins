import { emptyOutlook } from "./outlook";

/** What `App` hands Settings besides the settings themselves. */
export function settingsProps() {
  return {
    snapshot: null,
    outlook: emptyOutlook(),
    onAutoSwitch: () => {},
    locked: false,
    recoveryBlocked: false,
    onWake: () => {},
    pendingWake: null,
    wakeError: null,
  };
}
