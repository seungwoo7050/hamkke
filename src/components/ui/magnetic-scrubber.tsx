"use client";

import { useCallback, useRef, useState } from "react";
import { cn } from "cn";
import { triggerLightHaptic, useReducedMotionSafe } from "@/lib/motion";

export function MagneticScrubber({
  count,
  activeIndex,
  onChange,
  ariaLabel,
  className,
}: {
  count: number;
  activeIndex: number;
  onChange: (index: number) => void;
  ariaLabel: string;
  className?: string;
}) {
  const reduced = useReducedMotionSafe();
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoverPos, setHoverPos] = useState<number | null>(null);
  const lastEmittedRef = useRef(activeIndex);

  const clampedActive = count > 0 ? Math.max(0, Math.min(count - 1, activeIndex)) : 0;

  const commitIndex = useCallback(
    (nextIndex: number) => {
      if (count <= 0) return;
      const clamped = Math.max(0, Math.min(count - 1, nextIndex));
      if (clamped !== lastEmittedRef.current) {
        lastEmittedRef.current = clamped;
        triggerLightHaptic();
        onChange(clamped);
      }
    },
    [count, onChange],
  );

  const resolveFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || count <= 1) {
        return { fractional: 0, nearest: 0 };
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return { fractional: clampedActive, nearest: clampedActive };
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const fractional = ratio * (count - 1);
      return { fractional, nearest: Math.round(fractional) };
    },
    [clampedActive, count],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (count <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    lastEmittedRef.current = clampedActive;
    const { fractional, nearest } = resolveFromClientX(e.clientX);
    setHoverPos(fractional);
    commitIndex(nearest);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (count <= 0) return;
    const { fractional, nearest } = resolveFromClientX(e.clientX);
    setHoverPos(fractional);
    if (e.buttons > 0 || e.currentTarget.hasPointerCapture(e.pointerId)) {
      commitIndex(nearest);
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setHoverPos(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (count <= 1) return;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = clampedActive + 1;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = clampedActive - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = count - 1;
    if (next === null) return;
    e.preventDefault();
    lastEmittedRef.current = clampedActive;
    commitIndex(next);
  };

  const focusPos = hoverPos ?? clampedActive;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={count > 0 ? 1 : 0}
      aria-valuemax={count}
      aria-valuenow={count > 0 ? clampedActive + 1 : 0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onPointerLeave={() => setHoverPos(null)}
      onKeyDown={handleKeyDown}
      className={cn(
        "focus-visible:ring-ring/50 relative flex min-h-6 w-full cursor-pointer touch-none items-center justify-between gap-1 rounded-full px-1.5 outline-none select-none focus-visible:ring-2",
        className,
      )}
    >
      {Array.from({ length: count }).map((_, idx) => {
        const isActive = idx === clampedActive;
        const dist = Math.abs(idx - focusPos);
        const proximity = Math.max(0, 1 - dist / 2.2);
        const scaleY = reduced ? 1 : 1 + proximity * 0.65;

        return (
          <span
            key={idx}
            aria-hidden
            style={{ transform: `scaleY(${scaleY.toFixed(3)})` }}
            className={cn(
              "ease-standard h-2.5 w-1 origin-center rounded-full transition-[transform,background-color] duration-150",
              isActive ? "bg-primary" : dist < 1.5 ? "bg-foreground/55" : "bg-muted-foreground/35",
            )}
          />
        );
      })}
    </div>
  );
}
