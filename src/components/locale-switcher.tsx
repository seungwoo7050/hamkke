"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Languages } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "cn";
import { setLocaleAction } from "@/app/locale-action";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/i18n/config";

// 랜딩·로그인·데모·온보딩 등 비로그인/초기 화면 상단의 컴팩트 언어 전환기.
// 각 언어 이름은 그 언어로 표기하고 lang 속성을 달아 i18n 검증(e2e/i18n.spec.ts)과 호환한다.
export function LocaleSwitcher({ className }: { className?: string }) {
  const locale = useLocale();
  const router = useRouter();
  const t = useTranslations("settings");
  const [isPending, startTransition] = useTransition();

  function handleSelect(next: Locale) {
    if (next === locale || isPending) return;
    startTransition(async () => {
      await setLocaleAction(next);
      router.refresh();
    });
  }

  return (
    <div
      role="group"
      aria-label={t("language")}
      className={cn(
        "border-border bg-muted/60 inline-flex items-center gap-1 rounded-full border p-1 text-xs",
        className,
      )}
    >
      <Languages className="text-muted-foreground ml-1.5 size-3.5 shrink-0" aria-hidden />
      {LOCALES.map((l) => {
        const active = locale === l;
        return (
          <button
            key={l}
            type="button"
            lang={l}
            aria-pressed={active}
            disabled={isPending}
            onClick={() => handleSelect(l)}
            className={cn(
              "duration-fast ease-standard rounded-full px-2.5 py-1 transition-colors",
              active
                ? "bg-background text-foreground shadow-soft font-semibold"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {LOCALE_NAMES[l]}
          </button>
        );
      })}
    </div>
  );
}
