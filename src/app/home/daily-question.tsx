"use client";

import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Inbox, MessageCircleQuestion } from "lucide-react";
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
import { useNow } from "@/lib/use-now";
import { useTRPC } from "@/trpc/client";
import { EmptyRow, LoadingRow, LoadMore, Section } from "./memories/section";
import { QuestionMailboxSheet, useQuestionMailbox } from "./question-mailbox";
import { useSpaceBroadcast } from "./realtime-context";
import { usePartnerName, useSpace } from "./space-context";

export function useTodayQuestion() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { currentUserId } = useSpace();
  const now = useNow();

  // 상대가 답하면 카드 문구("답했어요")와 열린 시트의 상대 답, 사서함·지난 질문이 바로 바뀌게.
  useSpaceBroadcast<{ userId: string }>("question-answered", ({ userId }) => {
    if (userId === currentUserId) return;
    void queryClient.invalidateQueries(trpc.question.today.pathFilter());
    void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
    void queryClient.invalidateQueries(trpc.question.history.pathFilter());
  });

  const query = useQuery(trpc.question.today.queryOptions());
  const expiresAtMs = query.data?.expiresAt ? Date.parse(query.data.expiresAt) : null;

  // 앱을 열어 둔 채로 로컬 자정을 넘기면 새 날짜 질문과 사서함을 자동으로 다시 불러온다.
  useEffect(() => {
    if (expiresAtMs !== null && now.getTime() >= expiresAtMs) {
      void queryClient.invalidateQueries(trpc.question.pathFilter());
    }
  }, [expiresAtMs, now, queryClient, trpc]);

  return query;
}

function Answer({ who, children }: { who: string; children: React.ReactNode }) {
  return (
    <p className="text-muted-foreground text-sm leading-relaxed">
      <span className="text-foreground mr-1.5 font-semibold">{who}</span>
      {children}
    </p>
  );
}

// 하루 한 질문(PRD §3.2, 신규 기능 N6). 상대 답은 내가 먼저 답해야 열린다 -
// 서버(question.today)가 그 전엔 내용을 아예 보내지 않는다. 답하는 순간 여는
// 카드(상황 카드)는 사라지지만 시트는 열린 채로 상대 답을 보여줘야 하므로,
// 트리거와 분리된 제어형 시트로 둔다.
export function QuestionSheet({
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
  const now = useNow();
  const partnerName = usePartnerName();
  const names = fmt.particles(partnerName);
  const today = useTodayQuestion();
  const [draft, setDraft] = useState("");

  const answerMutation = useMutation(
    trpc.question.answer.mutationOptions({
      onSuccess: () => {
        setDraft("");
        void queryClient.invalidateQueries(trpc.question.today.pathFilter());
        void queryClient.invalidateQueries(trpc.question.mailbox.pathFilter());
        void queryClient.invalidateQueries(trpc.question.history.pathFilter());
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const data = today.data;
  const remainingMs = data ? Math.max(0, Date.parse(data.expiresAt) - now.getTime()) : 0;
  const remainingText = fmt.remaining(remainingMs);

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        {data && (
          <div className="flex flex-col gap-4">
            <DrawerHeader>
              <DrawerDescription className="flex items-center justify-between gap-2">
                <span>{t("today")}</span>
                <span className="inline-flex items-center gap-1 text-xs">
                  <Clock className="size-3.5" />
                  {remainingText ? t("countdown", { time: remainingText }) : t("closingSoon")}
                </span>
              </DrawerDescription>
              <DrawerTitle className="leading-snug">{data.question.text}</DrawerTitle>
            </DrawerHeader>
            {data.myAnswer ? (
              <div className="bg-muted flex flex-col gap-2 rounded-lg px-4 py-3">
                <Answer who={tc("me")}>{data.myAnswer}</Answer>
                <Answer who={partnerName}>
                  {data.partnerAnswer ?? t("partnerWillShow", names)}
                </Answer>
              </div>
            ) : (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!draft.trim()) return;
                  answerMutation.mutate({ content: draft.trim() });
                }}
              >
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={1000}
                  placeholder={
                    data.partnerAnswered ? t("partnerAnswered", names) : t("placeholder")
                  }
                />
                <p className="text-muted-foreground text-xs">{t("noEdit")}</p>
                <Button
                  type="submit"
                  size="lg"
                  disabled={!draft.trim() || answerMutation.isPending}
                >
                  {t("submit")}
                </Button>
              </form>
            )}
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

// dateKey는 저장 당시의 달력 날짜(YYYY-MM-DD)라 추가 타임존 변환 없이 그대로 읽는다.
function dateKeyToYMD(dateKey: string) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return { y, m, d };
}

// 기억 › 지나온 - 두 사람 모두 답한 질문만 노출한다.
// 한쪽만 답하고 지나간 질문은 양쪽 모두 지난 질문에서 숨기고 사서함으로 안내한다.
export function QuestionHistory() {
  const trpc = useTRPC();
  const t = useTranslations("question");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const partnerName = usePartnerName();
  const [mailboxOpen, setMailboxOpen] = useState(false);
  const mailbox = useQuestionMailbox();
  const history = useInfiniteQuery(
    trpc.question.history.infiniteQueryOptions(
      { limit: 20 },
      { getNextPageParam: (last) => last.nextCursor },
    ),
  );
  const items = history.data?.pages.flatMap((page) => page.items) ?? [];
  const inboxCount = mailbox.data?.inbox.length ?? 0;
  const waitingCount = mailbox.data?.waitingCount ?? 0;

  return (
    <Section title={t("history")}>
      {(inboxCount > 0 || waitingCount > 0) && (
        <button
          type="button"
          onClick={() => setMailboxOpen(true)}
          className="bg-muted hover:bg-muted/70 duration-fast ease-standard mb-3 flex w-full items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left transition-colors"
        >
          <Inbox className="text-primary size-4 shrink-0" />
          <span className="text-foreground min-w-0 flex-1 text-xs font-medium">
            {inboxCount > 0
              ? t("historyMailboxHint", { count: inboxCount })
              : t("historyWaitingHint", { name: partnerName, count: waitingCount })}
          </span>
          <span className="text-primary shrink-0 text-xs font-semibold">{t("openMailbox")}</span>
        </button>
      )}
      {history.isPending ? (
        <LoadingRow />
      ) : items.length === 0 ? (
        <EmptyRow>{t("historyEmpty")}</EmptyRow>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => (
            <article key={item.dateKey} className="bg-muted rounded-lg px-4 py-3">
              <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <MessageCircleQuestion className="size-4" />
                {fmt.ymd(dateKeyToYMD(item.dateKey))}
              </p>
              <p className="text-foreground mt-1 mb-2 text-sm font-semibold">
                {item.question?.text ?? t("missing")}
              </p>
              <div className="flex flex-col gap-1">
                <Answer who={tc("me")}>{item.myAnswer}</Answer>
                <Answer who={partnerName}>{item.partnerAnswer}</Answer>
              </div>
            </article>
          ))}
          <LoadMore
            hasMore={history.hasNextPage}
            loading={history.isFetchingNextPage}
            onLoad={() => void history.fetchNextPage()}
          />
        </div>
      )}
      <QuestionMailboxSheet open={mailboxOpen} onOpenChange={setMailboxOpen} />
    </Section>
  );
}
