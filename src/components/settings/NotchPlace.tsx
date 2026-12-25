import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** The little screen's inner height, and the tab on it, in px. */
const SCREEN = 96;
const TAB = 34;

const STEPS: Record<string, number> = { ArrowUp: -0.02, ArrowDown: 0.02, PageUp: -0.1, PageDown: 0.1, Home: -1, End: 1 };

/** Where the notch sits on the right edge: drag the tab, or use the arrow keys. */
export default function NotchPlace({ offset, on, onChange }: { offset: number | null; on: boolean; onChange: (offset: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  const dragging = useRef(false);
  const screen = useRef<HTMLDivElement>(null);
  const value = draft ?? offset ?? 0.5;

  const at = (e: PointerEvent) => {
    const top = (screen.current?.getBoundingClientRect().top ?? 0) + 5;
    return Math.max(0, Math.min(1, (e.clientY - top - TAB / 2) / (SCREEN - TAB)));
  };
  const save = (next: number) => {
    setDraft(next);
    onChange(next);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const step = STEPS[e.key];
    if (step === undefined) return;
    e.preventDefault();
    save(Math.max(0, Math.min(1, value + step)));
  };

  return (
    <div className={`scr${on ? "" : " off"}`} ref={screen}>
      <button
        type="button"
        role="slider"
        aria-label="Widget position on the screen edge"
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        aria-valuetext={value < 0.02 ? "Top" : value > 0.98 ? "Bottom" : `${Math.round(value * 100)}% down`}
        style={{ top: value * (SCREEN - TAB) }}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => dragging.current && setDraft(at(e))}
        onPointerUp={(e) => {
          if (!dragging.current) return;
          dragging.current = false;
          save(at(e));
        }}
        onPointerCancel={() => {
          dragging.current = false;
          setDraft(null);
        }}
      />
    </div>
  );
}
