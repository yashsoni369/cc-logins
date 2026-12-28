import { useId, useRef, useState, type ReactNode } from "react";

import Icon from "./Icon";

/** Before Safari 17 there is no popover: the button then shows and hides the card itself. */
const HAS_POPOVER = "popover" in HTMLElement.prototype;

interface InfoCardProps {
  /** What is shown beside the (i). */
  text: string;
  /** Read out after `text` when that says too little on its own. */
  about?: string;
  /** Something is not as expected here. */
  warn?: boolean;
  children: ReactNode;
}

/** A few words with an (i) that opens a small card. The browser closes it on Escape or a click elsewhere. */
export default function InfoCard({ text, about, warn, children }: InfoCardProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const moved = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const label = about ? `${text}: ${about}` : undefined;

  // Under the words, or above them when the window ends first.
  const place = () => {
    const at = button.current?.getBoundingClientRect();
    if (!at || !card.current) return;
    const { width, height } = card.current.getBoundingClientRect();
    const below = at.bottom + 8;
    card.current.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, at.left - 18))}px`;
    card.current.style.top = `${below + height > window.innerHeight - 12 ? Math.max(12, at.top - height - 8) : below}px`;
  };

  // It belongs to its words, so it goes when they move away from it.
  const onToggle = (isOpen: boolean) => {
    moved.current?.abort();
    if (!isOpen) return;
    place();
    moved.current = new AbortController();
    const { signal } = moved.current;
    const close = (e: Event) => {
      if (!(e.target instanceof Node && card.current?.contains(e.target))) card.current?.hidePopover();
    };
    window.addEventListener("resize", close, { signal });
    document.addEventListener("scroll", close, { signal, capture: true });
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={warn ? "info w" : "info"}
        popoverTarget={id}
        aria-label={label}
        onClick={HAS_POPOVER ? undefined : () => setOpen(!open)}
      >
        {text}
        <Icon name="info" />
      </button>
      <div
        ref={(el) => {
          card.current = el;
          if (el && !HAS_POPOVER && open) place();
        }}
        id={id}
        popover="auto"
        hidden={!HAS_POPOVER && !open}
        className="card"
        role="dialog"
        aria-label={label ?? text}
        onToggle={(e) => onToggle(e.newState === "open")}
      >
        {children}
      </div>
    </>
  );
}
