/**
 * Entry point for the notch window (`notch.html`).
 *
 * Its own React root because it is its own Tauri window (label "notch") with
 * its own webview, like the tray panel. Its styles are its own (`notch.css`):
 * nothing of the main window's reaches it.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import NotchPanel from "./components/notch/NotchPanel";
import "./styles/font.css";
import "./styles/notch.css";
import "./styles/water.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("#root element not found");
}

createRoot(container).render(
  <StrictMode>
    <NotchPanel />
  </StrictMode>,
);
