/**
 * The expanded notch's head: three icon buttons, in tab order before everything
 * else. Open the main window (↗), the native notch menu (⋯, which lists Open,
 * Settings, Hide notch and Quit) and collapse (⇥).
 *
 * It comes in two forms, because the approved design keeps the account's name
 * and active marker and these buttons in one row:
 *
 * - `inline`: just the buttons, handed to `QuotaView` as `headActions` so they
 *   end the active account's name row.
 * - `bar`: the app's name and the buttons, for the states with no active
 *   account to name (loading, no accounts, a failed load).
 */

const ICON_OPEN =
  "M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v3.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5H7";
const ICON_COLLAPSE = "M6 3.5 10.5 8 6 12.5M13.5 2.5v11";

export interface NotchHeadProps {
  /** `bar` adds the app's name in front of the buttons; `inline` is the buttons alone. */
  variant: "bar" | "inline";
  /** The native menu is open: reflected on the ⋯ button. */
  menuOpen: boolean;
  onOpenMain: () => void;
  /**
   * Open the native menu. With the ⋯ button's bottom-left corner in the notch
   * window's logical px, so the menu hangs from the button wherever the pointer
   * is (a keyboard press has no pointer). No anchor when the button has no
   * layout box to take one from.
   */
  onMenu: (anchor?: { x: number; y: number }) => void;
  onCollapse: () => void;
}

/** The point a menu opened from `button` hangs from, or none if it is not laid out. */
export function menuAnchor(button: Element): { x: number; y: number } | undefined {
  const rect = button.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return undefined;
  return { x: rect.left, y: rect.bottom };
}

export default function NotchHead({ variant, menuOpen, onOpenMain, onMenu, onCollapse }: NotchHeadProps) {
  const buttons = (
    <>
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
        onClick={(event) => onMenu(menuAnchor(event.currentTarget))}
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
    </>
  );

  if (variant === "inline") return <span className="notch-head is-inline">{buttons}</span>;
  return (
    <div className="notch-head">
      <span className="alias">CC Logins</span>
      <span className="sp" />
      {buttons}
    </div>
  );
}
