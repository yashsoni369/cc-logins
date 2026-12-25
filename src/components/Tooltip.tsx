import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface Tip {
  text: string;
  x: number;
  y: number;
}

/** One tooltip for every `[data-tip]`, on hover and keyboard focus. Its first line is bold.
 * The same words are always on the element's label, so screen readers skip this. */
export default function Tooltip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const find = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tip]") : null);
    const onMove = (e: PointerEvent) => {
      const el = e.pointerType === "touch" ? null : find(e);
      setTip(el?.dataset.tip ? { text: el.dataset.tip, x: e.clientX, y: el.getBoundingClientRect().top } : null);
    };
    const onFocus = (e: FocusEvent) => {
      const el = find(e);
      if (!el?.dataset.tip || !el.matches(":focus-visible")) return setTip(null);
      const r = el.getBoundingClientRect();
      setTip({ text: el.dataset.tip, x: r.left + r.width / 2, y: r.top });
    };
    const hide = () => setTip(null);
    document.addEventListener("pointermove", onMove);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", hide);
    return () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", hide);
    };
  }, []);

  // Measured after it is drawn, so it never hangs off an edge.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    // The top layer, opened last, so an open dialog never covers it.
    if (el.matches(":popover-open")) el.hidePopover();
    el.showPopover();
    const { width, height } = el.getBoundingClientRect();
    el.style.left = `${Math.max(6, Math.min(window.innerWidth - width - 6, tip.x - width / 2))}px`;
    const above = tip.y - height - 10;
    el.style.top = `${above < 6 ? tip.y + 26 : above}px`;
  }, [tip]);

  if (!tip) return null;
  const [head, ...rest] = tip.text.split("\n");
  return (
    <div ref={ref} className="tip" popover="manual" aria-hidden="true">
      <b>{head}</b>
      {rest.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </div>
  );
}
