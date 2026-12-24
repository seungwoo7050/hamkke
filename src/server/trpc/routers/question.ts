import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  isValidDateKey,
  localDateKey,
  nextLocalMidnight,
  questionByKey,
  questionForDateKey,
  resolveQuestionTimeZone,
  type DailyQuestion,
} from "@/lib/daily-question";
import { Prisma } from "@/generated/prisma/client";
import { josa } from "@/lib/josa";
import { prisma } from "@/lib/prisma";
import { sendPushToSpacePartner } from "@/lib/push";
import { broadcastToSpace } from "@/lib/supabase/broadcast";
import { runAfterResponse } from "@/server/after-response";
import { replyAsDemoBotToQuestion } from "@/server/demo";
import { consumeOrThrow, retryAfterMs } from "@/server/rate-limit";
import { QUESTION_REMIND_COOLDOWN_MS, questionRemindCheck } from "@/server/request-limits";
import { router, spaceProcedure } from "../init";
import { translator } from "@/i18n/server";
import { reportError } from "@/lib/report-error";

// 질문 문장은 요청자의 언어로 붙여 보낸다(두 사람이 각자의 언어로 같은 질문을 본다).
function withText(question: DailyQuestion, locale?: string) {
  return { key: question.key, text: translator(locale)(`questions.${question.key}`) };
}

async function getUserTimeZone(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  return resolveQuestionTimeZone(user?.timezone);
}

/** 지정 날짜 이전(< beforeDateKey) 중 정확히 한쪽만 답한 DailyAnswer 목록. */
async function findPastSingleAnswers(spaceId: string, beforeDateKey: string) {
  const groups = await prisma.dailyAnswer.groupBy({
    by: ["dateKey"],
    where: { spaceId, dateKey: { lt: beforeDateKey } },
    having: { userId: { _count: { equals: 1 } } },
    orderBy: { dateKey: "desc" },
  });
  if (groups.length === 0) return [];
  const dateKeys = groups.map((g) => g.dateKey);
  return prisma.dailyAnswer.findMany({
    where: { spaceId, dateKey: { in: dateKeys } },
    orderBy: { dateKey: "desc" },
  });
}

export const questionRouter = router({
  // 오늘의 질문 + 내 답. 각 사용자의 로컬 IANA 시간대 자정(DST 자동 반영) 기준으로
  // 하루가 바뀌며, 상대 답은 내가 먼저 답한 뒤에만 공개한다(PRD §3.2).
  today: spaceProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const timeZone = await getUserTimeZone(ctx.session.user.id);
    const dateKey = localDateKey(now, timeZone);
    const expiresAt = nextLocalMidnight(now, timeZone);

    const answers = await prisma.dailyAnswer.findMany({
      where: { spaceId: ctx.space.id, dateKey },
    });
    const mine = answers.find((a) => a.userId === ctx.session.user.id) ?? null;
    const partners = answers.find((a) => a.userId !== ctx.session.user.id) ?? null;

    return {
      dateKey,
      timeZone,
      expiresAt: expiresAt.toISOString(),
      question: withText(questionForDateKey(dateKey), ctx.locale),
      myAnswer: mine?.content ?? null,
      partnerAnswered: partners !== null,
      partnerAnswer: mine ? (partners?.content ?? null) : null,
    };
  }),

  // 질문 사서함: 지나간 날짜(< 내 로컬 오늘) 중 한쪽만 답한 질문.
  // - inbox: 상대는 답했지만 내가 아직 답하지 않은 질문(내용은 절대 내려보내지 않는다).
  // - waitingCount: 나는 답했지만 상대가 아직 답하지 않은 질문 수(조용한 상태 안내용).
  mailbox: spaceProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const myId = ctx.session.user.id;
    const timeZone = await getUserTimeZone(myId);
    const todayKey = localDateKey(now, timeZone);

    const [singleAnswers, remindWaitMs] = await Promise.all([
      findPastSingleAnswers(ctx.space.id, todayKey),
      retryAfterMs(questionRemindCheck(myId), now),
    ]);

    const inbox = singleAnswers
      .filter((a) => a.userId !== myId)
      .map((a) => {
        const q = questionByKey(a.questionKey) ?? questionForDateKey(a.dateKey);
        return {
          dateKey: a.dateKey,
          question: q ? withText(q, ctx.locale) : null,
          partnerAnsweredAt: a.createdAt.toISOString(),
        };
      });

    const waitingCount = singleAnswers.filter((a) => a.userId === myId).length;
    const remindAvailableAt =
      remindWaitMs > 0 ? new Date(now.getTime() + remindWaitMs).toISOString() : null;

    return {
      todayKey,
      inbox,
      waitingCount,
      remindAvailableAt,
    };
  }),

  // 한 번 답하면 고치지 않는다 - 상대가 이미 내 답을 봤을 수 있어서다.
  // dateKey를 생략하면 내 로컬 오늘 질문에 답하고, 사서함에 있는 지난 날짜(dateKey)를
  // 넘기면 뒤늦게 답해 둘의 답을 즉시 연다.
  answer: spaceProcedure
    .input(
      z.object({
        content: z.string().trim().min(1).max(1000),
        dateKey: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const myId = ctx.session.user.id;
      const t = translator(ctx.locale);
      const timeZone = await getUserTimeZone(myId);
      const todayKey = localDateKey(now, timeZone);
      const targetDateKey = input.dateKey ?? todayKey;

      if (input.dateKey) {
        if (!isValidDateKey(targetDateKey)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: t("errors.questionInvalidDate") });
        }
        if (targetDateKey > todayKey) {
          throw new TRPCError({ code: "BAD_REQUEST", message: t("errors.questionFutureDate") });
        }
      }

      const isLate = targetDateKey < todayKey;
      const partnerAnswerRow = await prisma.dailyAnswer.findFirst({
        where: {
          spaceId: ctx.space.id,
          dateKey: targetDateKey,
          userId: { not: myId },
        },
        select: { questionKey: true, content: true },
      });

      // 지난 날짜는 상대가 먼저 답해 사서함에 도착한 질문만 뒤늦게 답할 수 있다.
      if (isLate && !partnerAnswerRow) {
        throw new TRPCError({ code: "NOT_FOUND", message: t("errors.questionNotInMailbox") });
      }

      const questionKey = partnerAnswerRow?.questionKey ?? questionForDateKey(targetDateKey).key;
      let answer;
      try {
        answer = await prisma.dailyAnswer.create({
          data: {
            spaceId: ctx.space.id,
            userId: myId,
            dateKey: targetDateKey,
            questionKey,
            content: input.content,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new TRPCError({
            code: "CONFLICT",
            message: t(isLate ? "errors.questionPastAnswered" : "errors.questionAnswered"),
          });
        }
        throw error;
      }

      // 상대 화면의 오늘의 질문·사서함·지난 질문이 즉시 갱신되게 알린다(내용은 싣지 않는다).
      await broadcastToSpace(ctx.space.id, "question-answered", {
        userId: myId,
        dateKey: targetDateKey,
        isLate,
      });

      const unlocked = partnerAnswerRow !== null;

      // 질문 답변 알림과 데모 봇 반응은 응답 반환 뒤 백그라운드(after)로 처리한다.
      await runAfterResponse(async () => {
        const [me, partner] = await Promise.all([
          prisma.user.findUnique({ where: { id: myId }, select: { name: true } }),
          prisma.user.findFirst({
            where: { spaceId: ctx.space.id, id: { not: myId } },
            select: { timezone: true },
          }),
        ]);
        const partnerTodayKey = localDateKey(now, partner?.timezone);

        // 시차가 앞선 쪽이 상대의 '내일' 질문에 먼저 답한 경우엔 혼선 푸시를 보내지 않는다 -
        // 상대가 로컬 자정을 넘겨 그날에 진입하면 오늘의 질문에 자연스럽게 "답했어요"로 뜬다.
        const shouldPush = unlocked || targetDateKey <= partnerTodayKey;
        const pushKey =
          unlocked && targetDateKey < partnerTodayKey
            ? "push.questionPastUnlocked"
            : !unlocked && targetDateKey < partnerTodayKey
              ? "push.questionMailboxArrived"
              : "push.questionAnswered";

        await Promise.all([
          shouldPush
            ? sendPushToSpacePartner(ctx.space.id, myId, (pt) => {
                const name = me?.name?.trim() || pt("push.partnerFallback");
                return {
                  title: "Hamkke",
                  body: pt(pushKey, {
                    name,
                    nameSubj: josa(name, "이/가"),
                  }),
                };
              }).catch(reportError("push.questionAnswered"))
            : Promise.resolve(),
          replyAsDemoBotToQuestion({
            spaceId: ctx.space.id,
            senderId: myId,
            locale: ctx.locale,
          }).catch(reportError("demo.question")),
        ]);
      });

      return {
        ...answer,
        partnerAnswer: partnerAnswerRow?.content ?? null,
        unlocked,
        isLate,
      };
    }),

  // 먼저 답한 사람이 미답변 상대에게 사서함 답변을 조용히 요청한다(12시간 쿨다운).
  remind: spaceProcedure.mutation(async ({ ctx }) => {
    const now = new Date();
    const myId = ctx.session.user.id;
    const t = translator(ctx.locale);
    const timeZone = await getUserTimeZone(myId);
    const todayKey = localDateKey(now, timeZone);

    const singleAnswers = await findPastSingleAnswers(ctx.space.id, todayKey);
    const waitingCount = singleAnswers.filter((a) => a.userId === myId).length;
    if (waitingCount === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: t("errors.noWaitingQuestions") });
    }

    await consumeOrThrow(questionRemindCheck(myId), ctx.locale);

    await broadcastToSpace(ctx.space.id, "question-reminded", {
      senderId: myId,
      waitingCount,
    });

    await runAfterResponse(async () => {
      const me = await prisma.user.findUnique({ where: { id: myId }, select: { name: true } });
      await sendPushToSpacePartner(ctx.space.id, myId, (pt) => {
        const name = me?.name?.trim() || pt("push.partnerFallback");
        return {
          title: "Hamkke",
          body: pt("push.questionRemind", {
            name,
            nameSubj: josa(name, "이/가"),
            count: waitingCount,
          }),
        };
      }).catch(reportError("push.questionRemind"));
    });

    return {
      ok: true,
      waitingCount,
      remindAvailableAt: new Date(now.getTime() + QUESTION_REMIND_COOLDOWN_MS).toISOString(),
    };
  }),

  // "기억 › 지나온 › 지난 질문"용 - 두 사람 모두 답한 날만 최신순으로 노출한다.
  // 한쪽만 답한 질문은 양쪽 모두 지난 질문에서 숨기고, 사서함 흐름으로 처리한다.
  history: spaceProcedure
    .input(
      z
        .object({
          cursor: z.string().nullish(),
          limit: z.number().min(1).max(50).default(20),
        })
        .default({ limit: 20 }),
    )
    .query(async ({ ctx, input }) => {
      const completedGroups = await prisma.dailyAnswer.groupBy({
        by: ["dateKey"],
        where: {
          spaceId: ctx.space.id,
          ...(input.cursor ? { dateKey: { lt: input.cursor } } : {}),
        },
        having: { userId: { _count: { gte: 2 } } },
        orderBy: { dateKey: "desc" },
        take: input.limit + 1,
      });

      const hasMore = completedGroups.length > input.limit;
      const pageGroups = hasMore ? completedGroups.slice(0, input.limit) : completedGroups;
      const pageKeys = pageGroups.map((g) => g.dateKey);

      if (pageKeys.length === 0) {
        return { items: [], nextCursor: undefined };
      }

      const rows = await prisma.dailyAnswer.findMany({
        where: { spaceId: ctx.space.id, dateKey: { in: pageKeys } },
      });

      const byDate = new Map<
        string,
        { mine?: (typeof rows)[number]; partner?: (typeof rows)[number] }
      >();
      for (const row of rows) {
        const entry = byDate.get(row.dateKey) ?? {};
        if (row.userId === ctx.session.user.id) entry.mine = row;
        else entry.partner = row;
        byDate.set(row.dateKey, entry);
      }

      const items = pageKeys.flatMap((dateKey) => {
        const pair = byDate.get(dateKey);
        if (!pair?.mine || !pair?.partner) return [];
        const q = questionByKey(pair.mine.questionKey) ?? questionForDateKey(dateKey);
        return [
          {
            dateKey,
            question: q ? withText(q, ctx.locale) : null,
            myAnswer: pair.mine.content,
            partnerAnswer: pair.partner.content,
          },
        ];
      });

      return {
        items,
        nextCursor: hasMore ? pageKeys[pageKeys.length - 1] : undefined,
      };
    }),
});
