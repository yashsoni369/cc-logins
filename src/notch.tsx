/**
 * Entry point for the notch window (`notch.html`).
 *
 * Its own React root because it is its own Tauri window (label "notch") with
 * its own webview, like the tray popover. It imports `app.css` for the shared
 * primitives and `notch.css` after it, so the notch's rules win.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import NotchPanel from "./components/notch/NotchPanel";
import "./styles/app.css";
import "./styles/notch.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("#root element not found");
}

createRoot(container).render(
  <StrictMode>
    <NotchPanel />
  </StrictMode>,
);
