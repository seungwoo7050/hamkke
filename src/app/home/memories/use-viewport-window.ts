"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 뷰포트 ±1,200px 밖으로 벗어난 10개 블록은 직전 실측 높이를 minHeight로
 * 잠그고 내부 타일 DOM을 언마운트해 수천 장 스크롤 시에도 활성 DOM과 디코딩
 * 메모리를 일정 수준으로 고정한다.
 */
export function useViewportWindow(estimatedHeightPx: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const [lockedHeight, setLockedHeight] = useState<number>(estimatedHeightPx);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting) {
          setVisible(true);
        } else {
          const measured = el.offsetHeight;
          if (measured > 0) setLockedHeight(measured);
          setVisible(false);
        }
      },
      { rootMargin: "1200px 0px" },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return { ref, visible, lockedHeight };
}
