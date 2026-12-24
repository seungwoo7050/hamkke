"use client";

import { AnimatePresence, motion } from "motion/react";
import { cn } from "cn";
import { SPRING_SNAPPY, useReducedMotionSafe } from "@/lib/motion";

const DIGIT_RE = /^[0-9]$/;

export function RollingNumber({
  value,
  format,
  className,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const reduced = useReducedMotionSafe();
  const formatted = format ? format(value) : String(value);

  if (reduced) {
    return <span className={cn("tabular-nums", className)}>{formatted}</span>;
  }

  const chars = Array.from(formatted);

  return (
    <span className={cn("inline-flex items-baseline tabular-nums", className)}>
      {chars.map((char, idx) => {
        if (!DIGIT_RE.test(char)) {
          return (
            <span key={`sep-${idx}-${char}`} className="inline-block whitespace-pre">
              {char}
            </span>
          );
        }

        // 오른쪽(1의 자리) 기준으로 슬롯 키를 고정해 자릿수가 늘어나도 기존 자리가 튀지 않게 한다.
        const slotKey = `slot-${chars.length - idx}`;
        return (
          <span
            key={slotKey}
            className="relative inline-flex h-[1.15em] items-center justify-center overflow-hidden"
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={`${slotKey}-${char}`}
                initial={{ y: "60%", opacity: 0 }}
                animate={{ y: "0%", opacity: 1 }}
                exit={{ y: "-60%", opacity: 0 }}
                transition={SPRING_SNAPPY}
                className="inline-block"
              >
                {char}
              </motion.span>
            </AnimatePresence>
          </span>
        );
      })}
    </span>
  );
}
