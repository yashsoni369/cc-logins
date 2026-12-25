/** The notch's and tray panel's line icons, on a 24 px grid. */
const PATHS = {
  open: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  close: "M6 6l12 12M18 6L6 18",
  refresh: "M20 11a8 8 0 1 0-.8 5M20 5v6h-6",
  more: "M4.5 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0M17.5 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0",
  key: "M8 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h9M17.5 12v3.5M21 12v2.5",
} as const;

export default function Icon({ name, spin = false }: { name: keyof typeof PATHS; spin?: boolean }) {
  return (
    <svg className={`ni${spin ? " is-spinning" : ""}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
