"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CheckCircle2, Clock, Inbox, MessageCircleQuestion } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/use-format";
import { SPRING_GENTLE, useReducedMotionSafe } from "@/lib/motion";
import { useNow } from "@/lib/use-now";
import { useTRPC } from "@/trpc/client";
import { useSpaceBroadcast } from "./realtime-context";
import { usePartnerName, useSpace } from "./space-context";

function dateKeyToYMD(dateKey: string) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return { y, m, d };
}

type UnlockedPreview = {
  dateKey: string;
  questionText: string;
  myAnswer: string;
  partnerAnswer: string;
};

export function useQuestionMailbox() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();

  useSpaceBroadcast<{ userId: string }>("question-answered", ({ userId }) => {
    if (userId === currentUserId) return;
    void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
    void queryClient.invalidateQueries(trpc.question.history.pathFilter());
  });

  useSpaceBroadcast<{ senderId: string }>("question-reminded", ({ senderId }) => {
    if (senderId === currentUserId) return;
    void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
  });

  return useQuery(trpc.question.mailbox.queryOptions());
}

/**
 * 상단 바(TopBar) 우측의 질문 사서함 아이콘 버튼.
 * 내가 답하지 않은 지난 질문이 있으면 숫자 배지를, 상대 답을 기다리는 질문만
 * 있으면 조용한 점 인디케이터를 보여준다.
 */
export function QuestionMailboxButton() {
  const [open, setOpen] = useState(false);
  const t = useTranslations("question");
  const mailbox = useQuestionMailbox();
  const inboxCount = mailbox.data?.inbox.length ?? 0;
  const waitingCount = mailbox.data?.waitingCount ?? 0;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={
          inboxCount > 0 ? t("mailboxOpenWithCount", { count: inboxCount }) : t("mailboxOpen")
        }
        className="text-foreground relative rounded-full"
        onClick={() => setOpen(true)}
      >
        <Inbox className="size-5" />
        {inboxCount > 0 ? (
          <span className="bg-primary text-primary-foreground absolute -top-0.5 -right-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-full px-1 text-[11px] font-bold">
            {inboxCount > 99 ? "99+" : inboxCount}
          </span>
        ) : waitingCount > 0 ? (
          <span
            aria-hidden
            className="bg-muted-foreground/70 ring-background absolute top-1.5 right-1.5 size-2 rounded-full ring-2"
          />
        ) : null}
      </Button>
      <QuestionMailboxSheet open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * 질문 사서함 시트(Drawer).
 * - 상단: 지나간 질문 중 상대만 답한 항목(답변을 제출하면 즉시 둘의 답이 열리고 지난 질문으로 이동)
 * - 하단: 먼저 답한 사람에게 보이는 조용한 대기 상태 안내 + 12시간 쿨다운 답변 요청 버튼
 */
export function QuestionMailboxSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const t = useTranslations("question");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const partnerName = usePartnerName();
  const names = fmt.particles(partnerName);
  const now = useNow();
  const reduced = useReducedMotionSafe();
  const mailbox = useQuestionMailbox();

  const [activeDateKey, setActiveDateKey] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [unlocked, setUnlocked] = useState<UnlockedPreview | null>(null);

  const answerMutation = useMutation(
    trpc.question.answer.mutationOptions({
      onSuccess: (res, variables) => {
        const answeredItem = mailbox.data?.inbox.find((i) => i.dateKey === variables.dateKey);
        if (res.partnerAnswer && variables.dateKey) {
          setUnlocked({
            dateKey: variables.dateKey,
            questionText: answeredItem?.question?.text ?? t("missing"),
            myAnswer: res.content,
            partnerAnswer: res.partnerAnswer,
          });
        }
        setDraft("");
        setActiveDateKey(null);
        void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
        void queryClient.invalidateQueries(trpc.question.history.pathFilter());
        void queryClient.invalidateQueries(trpc.question.today.pathFilter());
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const remindMutation = useMutation(
    trpc.question.remind.mutationOptions({
      onSuccess: () => {
        toast(t("mailboxRemindSent", { name: partnerName }));
        void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const inbox = mailbox.data?.inbox ?? [];
  const waitingCount = mailbox.data?.waitingCount ?? 0;
  const remindAvailableAt = mailbox.data?.remindAvailableAt
    ? new Date(mailbox.data.remindAvailableAt)
    : null;
  const cooldownMs = remindAvailableAt ? remindAvailableAt.getTime() - now.getTime() : 0;
  const onCooldown = cooldownMs > 0;
  const cooldownLabel = onCooldown ? fmt.remaining(cooldownMs) : null;

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setActiveDateKey(null);
          setDraft("");
          setUnlocked(null);
        }
      }}
    >
      <DrawerContent>
        <div className="flex max-h-[80dvh] flex-col gap-4 overflow-y-auto">
          <DrawerHeader>
            <DrawerTitle>{t("mailboxTitle")}</DrawerTitle>
            <DrawerDescription>{t("mailboxSubtitle")}</DrawerDescription>
          </DrawerHeader>

          {unlocked && (
            <div className="border-primary/30 bg-primary/5 flex flex-col gap-2 rounded-lg border px-4 py-3">
              <p className="text-primary flex items-center gap-1.5 text-xs font-semibold">
                <CheckCircle2 className="size-4" />
                {t("mailboxUnlockedTitle")} · {fmt.ymd(dateKeyToYMD(unlocked.dateKey))}
              </p>
              <p className="text-foreground text-sm font-semibold">{unlocked.questionText}</p>
              <div className="flex flex-col gap-1">
                <p className="text-muted-foreground text-sm leading-relaxed">
                  <span className="text-foreground mr-1.5 font-semibold">{tc("me")}</span>
                  {unlocked.myAnswer}
                </p>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  <span className="text-foreground mr-1.5 font-semibold">{partnerName}</span>
                  {unlocked.partnerAnswer}
                </p>
              </div>
              <p className="text-muted-foreground text-xs">{t("mailboxUnlockedSub")}</p>
            </div>
          )}

          {mailbox.isPending ? (
            <p className="text-muted-foreground py-6 text-center text-sm">{tc("loading")}</p>
          ) : inbox.length === 0 && waitingCount === 0 && !unlocked ? (
            <div className="bg-muted flex flex-col items-center gap-2 rounded-lg px-4 py-8 text-center">
              <Inbox className="text-muted-foreground size-6" />
              <p className="text-muted-foreground text-sm">{t("mailboxEmpty")}</p>
            </div>
          ) : (
            <>
              {inbox.length > 0 && (
                <section className="flex flex-col gap-2.5">
                  <h3 className="text-muted-foreground text-xs font-semibold">
                    {t("mailboxInboxTitle")} ({inbox.length})
                  </h3>
                  {inbox.map((item) => {
                    const expanded = activeDateKey === item.dateKey;
                    return (
                      <article
                        key={item.dateKey}
                        className="bg-muted flex flex-col gap-2.5 rounded-2xl px-4 py-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                              <MessageCircleQuestion className="size-3.5 shrink-0" />
                              <span>{fmt.ymd(dateKeyToYMD(item.dateKey))}</span>
                              <span>·</span>
                              <span>{t("mailboxPartnerAnswered", names)}</span>
                            </p>
                            <p className="text-foreground mt-1 text-sm leading-snug font-semibold">
                              {item.question?.text ?? t("missing")}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={expanded ? "ghost" : "default"}
                            onClick={() => {
                              if (expanded) {
                                setActiveDateKey(null);
                                setDraft("");
                              } else {
                                setActiveDateKey(item.dateKey);
                                setDraft("");
                              }
                            }}
                          >
                            {expanded ? t("mailboxCancel") : t("submit")}
                          </Button>
                        </div>

                        <AnimatePresence initial={false}>
                          {expanded && (
                            <motion.form
                              initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                              animate={reduced ? { opacity: 1 } : { opacity: 1, height: "auto" }}
                              exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                              transition={reduced ? { duration: 0 } : SPRING_GENTLE}
                              className="flex flex-col gap-2.5 overflow-hidden pt-1"
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (!draft.trim()) return;
                                answerMutation.mutate({
                                  dateKey: item.dateKey,
                                  content: draft.trim(),
                                });
                              }}
                            >
                              <Textarea
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                maxLength={1000}
                                placeholder={t("placeholder")}
                                autoFocus
                              />
                              <p className="text-muted-foreground text-xs">{t("noEdit")}</p>
                              <Button
                                type="submit"
                                size="default"
                                disabled={!draft.trim() || answerMutation.isPending}
                              >
                                {t("mailboxAnswerCta")}
                              </Button>
                            </motion.form>
                          )}
                        </AnimatePresence>
                      </article>
                    );
                  })}
                </section>
              )}

              {waitingCount > 0 && (
                <section className="bg-muted/60 border-border flex flex-col gap-3 rounded-lg border px-4 py-3">
                  <div className="flex items-start gap-2.5">
                    <Clock className="text-muted-foreground mt-0.5 size-4 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-foreground text-sm font-medium">
                        {t("mailboxWaitingTitle", { name: partnerName, count: waitingCount })}
                      </p>
                      <p className="text-muted-foreground mt-0.5 text-xs">
                        {t("mailboxWaitingSub")}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={onCooldown || remindMutation.isPending}
                    onClick={() => remindMutation.mutate()}
                  >
                    <BellRing className="size-4" />
                    {remindMutation.isPending
                      ? t("mailboxRemindSending")
                      : onCooldown
                        ? cooldownLabel
                          ? t("mailboxRemindCooldown", { time: cooldownLabel })
                          : t("mailboxRemindSoon")
                        : t("mailboxRemind")}
                  </Button>
                </section>
              )}
            </>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
