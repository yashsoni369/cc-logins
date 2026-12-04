/**
 * The expanded notch's head: the app's name and three icon buttons, in tab
 * order before everything else. Open the main window (↗), the native notch
 * menu (⋯, which lists Open, Settings, Hide notch and Quit) and collapse (⇥).
 *
 * It is rendered through `QuotaDetails`' `header` slot, so it sits above the
 * banners in every state, including loading and "no accounts".
 */

const ICON_OPEN =
  "M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v3.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5H7";
const ICON_COLLAPSE = "M6 3.5 10.5 8 6 12.5M13.5 2.5v11";

export interface NotchHeadProps {
  /** The native menu is open: reflected on the ⋯ button. */
  menuOpen: boolean;
  onOpenMain: () => void;
  onMenu: () => void;
  onCollapse: () => void;
}

export default function NotchHead({ menuOpen, onOpenMain, onMenu, onCollapse }: NotchHeadProps) {
  return (
    <div className="notch-head">
      <span className="alias">CC Logins</span>
      <span className="sp" />
      <button
        type="button"
        className="icon-btn"
        aria-label="Open the main window"
        title="Open the main window"
        onClick={onOpenMain}
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
          <path d={ICON_OPEN} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label="More: Open CC Logins, Settings, Hide notch, Quit"
        title="More"
        onClick={onMenu}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <circle cx="3.5" cy="8" r="1.4" fill="currentColor" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" />
          <circle cx="12.5" cy="8" r="1.4" fill="currentColor" />
        </svg>
      </button>
      <button type="button" className="icon-btn" aria-label="Collapse" title="Collapse (Esc)" onClick={onCollapse}>
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
          <path d={ICON_COLLAPSE} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}
