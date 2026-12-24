"use client";

import { useReducedMotion } from "motion/react";

// DESIGN.md §3.4: 기존 컴포넌트 호환용 기본 스프링 프리셋을 유지하면서
// 의도별 공용 스프링 프리셋을 제공한다.
export const SPRING = { type: "spring", stiffness: 300, damping: 30 } as const;

export const SPRING_SNAPPY = { type: "spring", stiffness: 420, damping: 32, mass: 0.8 } as const;
export const SPRING_GENTLE = { type: "spring", stiffness: 280, damping: 28, mass: 0.9 } as const;
export const SPRING_SHEET = { type: "spring", stiffness: 320, damping: 34, mass: 1 } as const;
export const SPRING_BOUNCY = { type: "spring", stiffness: 380, damping: 20, mass: 0.8 } as const;

export function useReducedMotionSafe(): boolean {
  return Boolean(useReducedMotion());
}

export function triggerLightHaptic(durationMs = 6): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(durationMs);
    }
  } catch {
    // 진동 API 미지원/권한 제한 환경에서는 조용히 무시한다.
  }
}
