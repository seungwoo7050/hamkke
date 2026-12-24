"use client";

import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useFormat } from "@/i18n/use-format";
import { onAnyForegroundMessage, registerAnyPushOnOpen } from "@/lib/push-client";
import { matchAcceptLanguage } from "@/i18n/config";
import { useTRPC } from "@/trpc/client";
import { useSpaceBroadcast } from "./realtime-context";
import { usePartnerName, useSpace } from "./space-context";
import { TOUCH_RECEIVED_EVENT } from "./touch-received";

// 화면을 그리지 않고, 탭과 무관하게 앱이 열려 있는 동안 계속 살아 있어야 하는
// 부수효과만 모은다(layout.tsx). 전에는 채팅 화면(chat-view)과 시차 위젯이
// 각각 들고 있어서, 3탭으로 나누면 대화 탭에 들어가야만 푸시가 등록되는
// 문제가 생긴다.
export function AppEffects({ currentUserId }: { currentUserId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { summary } = useSpace();
  const partnerName = usePartnerName();
  const fmt = useFormat();
  const tq = useTranslations("question");
  const registerPushTokenMutation = useMutation(trpc.push.registerToken.mutationOptions());
  const setTimezoneMutation = useMutation(
    trpc.profile.setTimezone.mutationOptions({
      onSuccess: () => {
        // 최초 로그인 직후나 여행으로 시간대가 바뀌면 로컬 자정 기준 질문·사서함을 바로 갱신한다.
        void queryClient.invalidateQueries(trpc.question.pathFilter());
      },
    }),
  );
  const setDeviceLocaleMutation = useMutation(trpc.profile.setDeviceLocale.mutationOptions());

  useEffect(() => {
    // 브라우저가 아는 실제 타임존·기기 언어가 저장값과 다를 때만 동기화해
    // 매 진입마다 불필요한 DB 쓰기 트랜잭션이 발생하지 않게 한다.
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (detected && detected !== summary.me.timezone) {
      setTimezoneMutation.mutate({ timezone: detected });
    }
    const detectedLocale = matchAcceptLanguage(navigator.languages.join(","));
    if (detectedLocale !== (summary.me.deviceLocale ?? null)) {
      setDeviceLocaleMutation.mutate({ locale: detectedLocale });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let unsubscribeForeground: (() => void) | undefined;

    registerAnyPushOnOpen()
      .then((token) => {
        if (token) registerPushTokenMutation.mutate({ token });
      })
      .catch(() => {});

    // 앱이 열려 있을 땐 시스템 알림 대신 토스트로 보여준다(포그라운드에서는
    // FCM이 시스템 알림을 자동으로 띄우지 않는다).
    onAnyForegroundMessage((body) => toast(body))
      .then((unsub) => {
        unsubscribeForeground = unsub;
      })
      .catch(() => {});

    return () => unsubscribeForeground?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useSpaceBroadcast<{ senderId: string }>("touch", ({ senderId }) => {
    if (senderId !== currentUserId) window.dispatchEvent(new CustomEvent(TOUCH_RECEIVED_EVENT));
  });

  useSpaceBroadcast<{ senderId: string; waitingCount: number }>(
    "question-reminded",
    ({ senderId, waitingCount }) => {
      if (senderId === currentUserId) return;
      toast(
        tq("mailboxRemindToast", {
          ...fmt.particles(partnerName),
          count: waitingCount,
        }),
      );
      void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
    },
  );

  return null;
}
