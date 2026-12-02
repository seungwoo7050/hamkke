"use client";

import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Languages } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { cn } from "cn";
import { setLocaleAction } from "@/app/locale-action";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/i18n/config";
import { useTRPC } from "@/trpc/client";
import { usePartnerName } from "./space-context";

// 설정 시트의 언어 선택(PRD §3.8). 언어 이름은 그 언어로 쓴다("한국어"/"English").
// 바꾸면 서버 액션으로 쿠키와 DB를 한 번에 맞추고 서버 렌더를 새로 받은 뒤, 언어별
// 서버 문구가 실린 쿼리(질문·항공편·홈)만 선별 갱신해 동시 커넥션 폭주를 피한다.
export function LanguageSection() {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
  const t = useTranslations("settings");
  const locale = useLocale();
  const partnerName = usePartnerName();
  const setLocale = useMutation({
    mutationFn: (nextLocale: Locale) => setLocaleAction(nextLocale),
    onSuccess: () => {
      router.refresh();
      void Promise.all([
        queryClient.invalidateQueries(trpc.question.pathFilter()),
        queryClient.invalidateQueries(trpc.flight.pathFilter()),
        queryClient.invalidateQueries(trpc.home.pathFilter()),
      ]);
    },
    onError: () => toast.error(t("languageFailed")),
  });

  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex items-center gap-3">
        <Languages className="text-dusk-ink size-5" />
        <div className="flex-1">
          <p className="text-foreground text-base font-medium">{t("language")}</p>
          <p className="text-muted-foreground text-sm">{t("languageSub", { name: partnerName })}</p>
        </div>
      </div>
      <div className="ml-8 grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("language")}>
        {LOCALES.map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            lang={l}
            aria-checked={locale === l}
            disabled={setLocale.isPending}
            onClick={() => locale !== l && setLocale.mutate(l)}
            className={cn(
              "border-input duration-base ease-standard h-11 rounded-lg border text-base transition-colors",
              locale === l && "border-primary bg-primary/10 font-semibold",
            )}
          >
            {LOCALE_NAMES[l]}
          </button>
        ))}
      </div>
    </div>
  );
}
