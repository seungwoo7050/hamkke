"use client";

import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Heart } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { pickFlight } from "@/lib/flight";
import {
  SPRING_BOUNCY,
  SPRING_SNAPPY,
  triggerLightHaptic,
  useReducedMotionSafe,
} from "@/lib/motion";
import { useNow } from "@/lib/use-now";
import { useTRPC } from "@/trpc/client";
import { useFlights } from "./flights";
import { useSpaceBroadcast } from "./realtime-context";
import { usePartnerName, useSpace } from "./space-context";

const SENT_FEEDBACK_MS = 2400;

// "생각하고 있어요" - 이 앱의 주인공(DESIGN.md §2 Minimal Intimate Objects).
// 1비트 신호라도 보낸 감각과 받은 사실이 드러나야 친밀감 채널로 기능하므로(Kaye, CHI '05)
// 누르는 즉시 하트가 채워지고, 마지막으로 받은 시각과 오늘 주고받은 횟수를 버튼 아래 보여준다.
export function TouchHero() {
  const trpc = useTRPC();
  const { currentUserId, summary } = useSpace();
  const now = useNow();
  const reduced = useReducedMotionSafe();
  const t = useTranslations("touch");
  const fmt = useFormat();
  const partnerName = usePartnerName();
  const [lastReceivedAt, setLastReceivedAt] = useState<Date | null>(
    summary.lastTouchReceivedAt ? new Date(summary.lastTouchReceivedAt) : null,
  );
  const [sentCount, setSentCount] = useState(summary.touchToday.sent);
  const [receivedCount, setReceivedCount] = useState(summary.touchToday.received);
  const [justSent, setJustSent] = useState(false);
  const [pulseKey, setPulseKey] = useState(0);
  const flights = useFlights();
  const picked = flights.data ? pickFlight(flights.data, now) : null;
  const partnerFlying = picked?.phase === "inFlight" && picked.flight.travelerId !== currentUserId;

  const sendMutation = useMutation(
    trpc.touch.send.mutationOptions({
      onMutate: () => {
        setSentCount((prev) => prev + 1);
        setJustSent(true);
        setPulseKey((prev) => prev + 1);
        triggerLightHaptic(12);
      },
      onError: () => {
        setSentCount((prev) => Math.max(0, prev - 1));
        setJustSent(false);
        toast.error(t("failed"));
      },
    }),
  );

  useEffect(() => {
    if (!justSent) return;
    const id = setTimeout(() => setJustSent(false), SENT_FEEDBACK_MS);
    return () => clearTimeout(id);
  }, [justSent, pulseKey]);

  useSpaceBroadcast<{ senderId: string; createdAt: string }>("touch", ({ senderId, createdAt }) => {
    if (senderId !== currentUserId) {
      setLastReceivedAt(new Date(createdAt));
      setReceivedCount((prev) => prev + 1);
    }
  });

  const heartFilled = justSent || sentCount > 0;
  const todayCaption =
    sentCount > 0 && receivedCount > 0
      ? t("todayBoth", { sent: sentCount, received: receivedCount, name: partnerName })
      : sentCount > 0
        ? t("todaySent", { count: sentCount })
        : receivedCount > 0
          ? t("todayReceived", { count: receivedCount, name: partnerName })
          : null;

  return (
    <section aria-label={t("label")} className="mt-6 px-4">
      <motion.div
        whileTap={reduced ? undefined : { scale: 0.97 }}
        transition={SPRING_SNAPPY}
        className="relative"
      >
        <Button
          type="button"
          size="lg"
          className="relative w-full overflow-hidden rounded-2xl text-base"
          disabled={sendMutation.isPending}
          onClick={() => sendMutation.mutate()}
        >
          <span className="relative inline-flex items-center justify-center">
            <AnimatePresence>
              {!reduced && pulseKey > 0 && justSent && (
                <>
                  <motion.span
                    key={`ring-ember-${pulseKey}`}
                    aria-hidden
                    className="border-ember pointer-events-none absolute inset-0 rounded-full border-2"
                    initial={{ scale: 0.85, opacity: 0.7 }}
                    animate={{ scale: 2.1, opacity: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.55, ease: "easeOut" }}
                  />
                  <motion.span
                    key={`ring-glow-${pulseKey}`}
                    aria-hidden
                    className="border-glow pointer-events-none absolute inset-0 rounded-full border-2"
                    initial={{ scale: 0.75, opacity: 0.65 }}
                    animate={{ scale: 2.6, opacity: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.7, delay: 0.06, ease: "easeOut" }}
                  />
                </>
              )}
            </AnimatePresence>
            <motion.span
              key={pulseKey}
              initial={!reduced && pulseKey > 0 ? { scale: 0.8 } : false}
              animate={!reduced && pulseKey > 0 ? { scale: [1, 1.32, 0.94, 1] } : { scale: 1 }}
              transition={reduced ? { duration: 0 } : SPRING_BOUNCY}
              className="inline-flex"
            >
              <Heart className={cn("size-6 transition-colors", heartFilled && "fill-current")} />
            </motion.span>
          </span>
          {justSent ? t("sent", { name: partnerName }) : t("send")}
        </Button>
      </motion.div>
      <p className="font-handwritten text-dusk-ink mt-2.5 min-h-7 text-lg">
        {partnerFlying
          ? // 비행 중엔 인터넷이 없을 수 있다 - 보낸 마음이 사라지지 않는다는 걸 먼저 말한다.
            t("partnerFlying")
          : lastReceivedAt
            ? t("lastReceived", {
                ...fmt.particles(partnerName),
                when: fmt.relativeAdverb(lastReceivedAt, now),
              })
            : t("empty", { name: partnerName })}
      </p>
      {todayCaption && <p className="text-muted-foreground mt-0.5 text-xs">{todayCaption}</p>}
    </section>
  );
}
