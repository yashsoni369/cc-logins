/**
 * The notch's drag grip: a 14 px row at the bottom of every size, with the
 * handle in the right-hand 44 px column so it stays on the same screen spot
 * when the notch grows to the left.
 *
 * The window is moved by the backend, not by this component: pointer events only
 * say "start", "follow the cursor" and "stop" (`notchDragStart` / `Move` / `End`),
 * and the backend reads the cursor itself, clamps it to the work area and saves
 * the position once on release. The keyboard does the same in steps
 * (`notchNudge`), and the position is saved once, 600 ms after the last key.
 *
 * Every call goes through one promise chain so they reach the backend in the
 * order they were made: a move can never overtake the start, nor an end the
 * last move.
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { notchCommitOffset, notchDragEnd, notchDragMove, notchDragStart, notchNudge } from "@/lib/api";
import type { NudgeStep } from "@/types";

/** How long after the last key press the position is saved. */
export const NUDGE_COMMIT_DELAY_MS = 600;

const KEY_STEPS: Readonly<Record<string, NudgeStep>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  PageUp: "pageUp",
  PageDown: "pageDown",
  Home: "home",
  End: "end",
};

/** Within this of an end of the travel range counts as being at it. */
const LIMIT_EPSILON = 0.002;

type GripGlyph = "idle" | "drag" | "top" | "bottom";

const GLYPHS: Readonly<Record<GripGlyph, string>> = {
  // Two short bars: grab here.
  idle: "M2 4h12M2 8h12",
  // Up and down chevrons: both ways are free.
  drag: "M4.5 4.5 8 1.8l3.5 2.7M4.5 7.5 8 10.2l3.5-2.7",
  // A flat bar on top, a chevron below: it can only go down.
  top: "M2 2.5h12M4.5 6.5 8 9.2l3.5-2.7",
  // A chevron above a flat bar: it can only go up.
  bottom: "M4.5 5.5 8 2.8l3.5 2.7M2 9.5h12",
};

export interface NotchGripProps {
  /** Where the notch sits along its travel, 0..1; null = centred. */
  offset: number | null;
  /** Called when a drag starts and ends, so the panel can hold its size meanwhile. */
  onDraggingChange?: (dragging: boolean) => void;
  /** Called with the offset each move, nudge or drag end reached. */
  onOffsetChange?: (offset: number) => void;
  /**
   * Called once the backend has answered the end of a drag (saved or failed),
   * and never before: only then may the panel resize the window again.
   */
  onDragSettled?: () => void;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export default function NotchGrip({ offset, onDraggingChange, onOffsetChange, onDragSettled }: NotchGripProps) {
  const [reached, setReached] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const frame = useRef<number | null>(null);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draggingRef = useRef(false);
  // Counts presses. A drag's end settles the panel's layout only while it is
  // still the latest drag: grabbing again before the first end was answered
  // makes the second drag the owner of the hold (M2).
  const dragSeq = useRef(0);
  const callbacks = useRef({ onDraggingChange, onOffsetChange, onDragSettled });
  callbacks.current = { onDraggingChange, onOffsetChange, onDragSettled };

  // A new offset from the backend (status event) replaces what a move reached.
  useEffect(() => {
    setReached(null);
  }, [offset]);

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T | undefined> => {
    const next = chain.current.then(task, task);
    // Never let one failed call poison the calls after it.
    chain.current = next.catch(() => undefined);
    return next.catch(() => undefined);
  }, []);

  const report = useCallback((value: number | undefined) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    const next = clamp01(value);
    setReached(next);
    callbacks.current.onOffsetChange?.(next);
  }, []);

  const cancelFrame = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
  }, []);

  const finishDrag = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const element = event.currentTarget;
      if (element.hasPointerCapture?.(event.pointerId)) element.releasePointerCapture(event.pointerId);
      // A move still waiting for its frame is sent now, so the notch ends
      // where the pointer was released.
      if (frame.current !== null) {
        cancelFrame();
        void enqueue(() => notchDragMove()).then(report);
      }
      const drag = dragSeq.current;
      void enqueue(() => notchDragEnd()).then((status) => {
        if (status && typeof status.offset === "number") report(status.offset);
        if (drag === dragSeq.current && !draggingRef.current) callbacks.current.onDragSettled?.();
      });
      setDragging(false);
      callbacks.current.onDraggingChange?.(false);
    },
    [cancelFrame, enqueue, report],
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || draggingRef.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    draggingRef.current = true;
    dragSeq.current += 1;
    setDragging(true);
    callbacks.current.onDraggingChange?.(true);
    void enqueue(() => notchDragStart());
  };

  const onPointerMove = () => {
    if (!draggingRef.current) return;
    // The backend reads the cursor itself; one call per frame is plenty.
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      void enqueue(() => notchDragMove()).then(report);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = KEY_STEPS[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    // The panel's own arrow keys move between rows; here they move the notch.
    event.preventDefault();
    event.stopPropagation();
    void enqueue(() => notchNudge(step)).then(report);
    if (commitTimer.current !== null) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null;
      void enqueue(() => notchCommitOffset());
    }, NUDGE_COMMIT_DELAY_MS);
  };

  // Leaving with a nudge unsaved must not lose it.
  useEffect(
    () => () => {
      cancelFrame();
      if (commitTimer.current !== null) {
        clearTimeout(commitTimer.current);
        commitTimer.current = null;
        void notchCommitOffset().catch(() => undefined);
      }
    },
    [cancelFrame],
  );

  const position = clamp01(reached ?? offset ?? 0.5);
  const percent = Math.round(position * 100);
  const glyph: GripGlyph = dragging
    ? "drag"
    : position <= LIMIT_EPSILON
      ? "top"
      : position >= 1 - LIMIT_EPSILON
        ? "bottom"
        : "idle";

  return (
    <div
      className="ngrip"
      role="slider"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Notch position"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={`${percent}% down the screen`}
      title="Drag to move up or down"
      data-grip-state={glyph}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onKeyDown={onKeyDown}
    >
      <span className="ngrip-h">
        <svg viewBox="0 0 16 12" fill="none" aria-hidden="true" focusable="false">
          <path d={GLYPHS[glyph]} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </div>
  );
}
