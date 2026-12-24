"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { QuestionMailboxButton } from "./question-mailbox";
import { SettingsSheet } from "./settings-sheet";

// 탭 상단 공통 바 - 왼쪽은 탭마다 다른 제목, 오른쪽은 질문 사서함과
// 설정 시트를 여는 내 아바타(DESIGN.md §4). 스크롤 시 미묘한 글래스 헤더로 전환한다.
export function TopBar({ children }: { children: React.ReactNode }) {
  const headerRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const parent = headerRef.current?.parentElement ?? null;
    const readScrolled = () =>
      (typeof window !== "undefined" && window.scrollY > 8) || (parent?.scrollTop ?? 0) > 8;

    const onScroll = () => setScrolled(readScrolled());
    onScroll();

    window.addEventListener("scroll", onScroll, { passive: true });
    parent?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      parent?.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <header
      ref={headerRef}
      className={cn(
        "duration-base ease-standard sticky top-0 z-30 flex shrink-0 items-center justify-between border-b px-4 pt-4 pb-3 transition-[background-color,border-color,backdrop-filter]",
        scrolled
          ? "bg-background/85 border-border/70 backdrop-blur-md"
          : "border-transparent bg-transparent",
      )}
    >
      {children}
      <div className="flex items-center gap-1">
        <QuestionMailboxButton />
        <SettingsSheet />
      </div>
    </header>
  );
}
