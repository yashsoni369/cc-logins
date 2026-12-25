/**
 * Entry point for the tray popover window (`popover.html`).
 *
 * A separate React root from `main.tsx` because this is a separate Tauri
 * window (label "popover") with its own webview — Tauri does not let two
 * windows share a single page. It shares `notch.css` with the notch, whose
 * full panel it shows, and nothing with the main window.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import PopoverPanel from "./components/PopoverPanel";
import "./styles/font.css";
import "./styles/notch.css";
import "./styles/water.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("#root element not found");
}

createRoot(container).render(
  <StrictMode>
    <PopoverPanel />
  </StrictMode>,
);
