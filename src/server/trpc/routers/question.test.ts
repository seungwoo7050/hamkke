import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  localDateKey,
  nextLocalMidnight,
  questionForDateKey,
  shiftDateKey,
} from "@/lib/daily-question";
import { translator } from "@/i18n/server";
import { prisma } from "@/lib/prisma";
import { createCallerFactory } from "../init";
import { appRouter } from "./_app";

// 푸시는 실제 FCM 대신 호출 여부·문구만 확인한다(발송 자체는 push 경로의 다른
// 기능들이 실기기로 검증됨).
const pushMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/push", () => ({ sendPushToSpacePartner: pushMock }));

const createCaller = createCallerFactory(appRouter);

async function callerFor(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return createCaller({
    session: {
      user: { id: user.id, spaceId: user.spaceId, name: null, email: null, image: null },
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    },
    baseUrl: "http://localhost:3000",
  });
}

describe("question 라우터 (통합)", () => {
  let userAId: string;
  let userBId: string;
  let spaceId: string;

  beforeEach(async () => {
    pushMock.mockClear();
    const [a, b] = await Promise.all([
      prisma.user.create({
        data: {
          email: `test-question-a-${randomUUID()}@example.com`,
          name: "민준",
          timezone: "Asia/Seoul",
        },
      }),
      prisma.user.create({
        data: {
          email: `test-question-b-${randomUUID()}@example.com`,
          name: "서연",
          timezone: "Asia/Seoul",
        },
      }),
    ]);
    userAId = a.id;
    userBId = b.id;

    const space = await prisma.space.create({
      data: {
        status: "active",
        inviteCode: randomUUID().slice(0, 6).toUpperCase(),
        inviteCodeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    spaceId = space.id;
    await prisma.user.updateMany({ where: { id: { in: [userAId, userBId] } }, data: { spaceId } });
  });

  afterEach(async () => {
    await prisma.rateLimitHit.deleteMany({
      where: { subject: { in: [userAId, userBId] } },
    });
    await prisma.dailyAnswer.deleteMany({ where: { spaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it("스페이스 멤버가 아니면 조회할 수 없다", async () => {
    const outsider = await prisma.user.create({
      data: { email: `test-question-c-${randomUUID()}@example.com` },
    });
    try {
      const caller = await callerFor(outsider.id);
      await expect(caller.question.today()).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it("오늘의 질문은 사용자의 로컬 IANA 시간대 날짜와 다음 자정 마감 시각을 반환한다", async () => {
    const now = new Date();
    const today = await (await callerFor(userAId)).question.today();
    const dateKey = localDateKey(now, "Asia/Seoul");
    expect(today.dateKey).toBe(dateKey);
    expect(today.timeZone).toBe("Asia/Seoul");
    expect(today.expiresAt).toBe(nextLocalMidnight(now, "Asia/Seoul").toISOString());
    expect(today.question).toMatchObject(questionForDateKey(dateKey));
    expect(today.question.text).toMatch(/[가-힣]/);
    expect(today.myAnswer).toBeNull();
  });

  it("상대 답은 내가 답하기 전엔 숨겨지고, 답한 뒤에 공개된다", async () => {
    const callerA = await callerFor(userAId);
    const callerB = await callerFor(userBId);
    await callerB.question.answer({ content: "보고 싶어" });

    const before = await callerA.question.today();
    expect(before.partnerAnswered).toBe(true);
    expect(before.partnerAnswer).toBeNull();

    const res = await callerA.question.answer({ content: "나도" });
    expect(res.unlocked).toBe(true);
    expect(res.partnerAnswer).toBe("보고 싶어");

    const after = await callerA.question.today();
    expect(after.myAnswer).toBe("나도");
    expect(after.partnerAnswer).toBe("보고 싶어");
  });

  it("같은 날 두 번 답할 수 없다", async () => {
    const caller = await callerFor(userAId);
    await caller.question.answer({ content: "첫 답" });
    await expect(caller.question.answer({ content: "고친 답" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("history는 두 사람 모두 답한 날만 최신순으로 노출하고 편측 답변은 양쪽 다 숨긴다", async () => {
    await prisma.dailyAnswer.createMany({
      data: [
        { spaceId, userId: userAId, dateKey: "2026-09-01", questionKey: "q001", content: "A1" },
        { spaceId, userId: userBId, dateKey: "2026-09-01", questionKey: "q001", content: "B1" },
        // A만 답한 날 -> A, B 양쪽 history 모두에서 숨겨져야 한다
        { spaceId, userId: userAId, dateKey: "2026-09-02", questionKey: "q002", content: "A2" },
        // B만 답한 날 -> A, B 양쪽 history 모두에서 숨겨져야 한다
        { spaceId, userId: userBId, dateKey: "2026-09-03", questionKey: "q003", content: "B3" },
      ],
    });

    const [historyA, historyB] = await Promise.all([
      (await callerFor(userAId)).question.history(),
      (await callerFor(userBId)).question.history(),
    ]);

    expect(historyA.items.map((h) => h.dateKey)).toEqual(["2026-09-01"]);
    expect(historyA.items[0]).toMatchObject({ myAnswer: "A1", partnerAnswer: "B1" });
    expect(historyA.items[0].question?.key).toBe("q001");

    expect(historyB.items.map((h) => h.dateKey)).toEqual(["2026-09-01"]);
    expect(historyB.items[0]).toMatchObject({ myAnswer: "B1", partnerAnswer: "A1" });
  });

  it("지나간 편측 답변은 미답변자 사서함(내용 비공개)과 답변자 대기 건수에 분리 표시된다", async () => {
    const todayKey = localDateKey(new Date(), "Asia/Seoul");
    const d1 = shiftDateKey(todayKey, -1);
    const d2 = shiftDateKey(todayKey, -2);
    const d3 = shiftDateKey(todayKey, -3);

    await prisma.dailyAnswer.createMany({
      data: [
        // B만 답함 -> A의 사서함 inbox, B의 waitingCount
        { spaceId, userId: userBId, dateKey: d1, questionKey: "q005", content: "비밀 답" },
        // A만 답함 -> B의 사서함 inbox, A의 waitingCount
        { spaceId, userId: userAId, dateKey: d2, questionKey: "q006", content: "A의 비밀" },
        // 둘 다 답함 -> 사서함에서 제외
        { spaceId, userId: userAId, dateKey: d3, questionKey: "q007", content: "A3" },
        { spaceId, userId: userBId, dateKey: d3, questionKey: "q007", content: "B3" },
      ],
    });

    const mailboxA = await (await callerFor(userAId)).question.mailbox();
    expect(mailboxA.inbox.map((i) => i.dateKey)).toEqual([d1]);
    expect(JSON.stringify(mailboxA)).not.toContain("비밀 답");
    expect(mailboxA.waitingCount).toBe(1);

    const mailboxB = await (await callerFor(userBId)).question.mailbox();
    expect(mailboxB.inbox.map((i) => i.dateKey)).toEqual([d2]);
    expect(JSON.stringify(mailboxB)).not.toContain("A의 비밀");
    expect(mailboxB.waitingCount).toBe(1);
  });

  it("사서함에 있는 지난 질문에 뒤늦게 답하면 즉시 둘의 답이 열리고 양쪽 history로 이동한다", async () => {
    const todayKey = localDateKey(new Date(), "Asia/Seoul");
    const yesterday = shiftDateKey(todayKey, -1);
    const twoDaysAgo = shiftDateKey(todayKey, -2);
    const tomorrow = shiftDateKey(todayKey, 1);

    await prisma.dailyAnswer.create({
      data: {
        spaceId,
        userId: userBId,
        dateKey: yesterday,
        questionKey: "q004",
        content: "어제 먼저 적어뒀어",
      },
    });

    const callerA = await callerFor(userAId);
    // 사서함에 없는 과거 날짜나 미래 날짜는 거부된다
    await expect(
      callerA.question.answer({ dateKey: twoDaysAgo, content: "임의 과거" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      callerA.question.answer({ dateKey: tomorrow, content: "미래" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // 사서함 질문에 답변 제출 -> 즉시 상대 답 공개 + 해제 푸시 발송
    const res = await callerA.question.answer({ dateKey: yesterday, content: "늦어서 미안!" });
    expect(res.unlocked).toBe(true);
    expect(res.isLate).toBe(true);
    expect(res.partnerAnswer).toBe("어제 먼저 적어뒀어");

    const [mailboxA, historyA, historyB] = await Promise.all([
      callerA.question.mailbox(),
      callerA.question.history(),
      (await callerFor(userBId)).question.history(),
    ]);
    expect(mailboxA.inbox).toHaveLength(0);
    expect(historyA.items.map((h) => h.dateKey)).toEqual([yesterday]);
    expect(historyB.items.map((h) => h.dateKey)).toEqual([yesterday]);

    expect(pushMock).toHaveBeenCalledTimes(1);
    const [, , build] = pushMock.mock.calls[0] as unknown as [
      string,
      string,
      (t: ReturnType<typeof translator>) => { body: string },
    ];
    expect(build(translator("ko")).body).toContain("지나간 질문에 답했어요");
    expect(build(translator("en")).body).toContain("answered a past question");
  });

  it("답변 요청(remind)은 대기 중인 지난 질문이 있을 때 푸시를 보내고 12시간 쿨다운이 걸린다", async () => {
    const callerA = await callerFor(userAId);
    await expect(callerA.question.remind()).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const yesterday = shiftDateKey(localDateKey(new Date(), "Asia/Seoul"), -1);
    await prisma.dailyAnswer.create({
      data: {
        spaceId,
        userId: userAId,
        dateKey: yesterday,
        questionKey: "q002",
        content: "기다려",
      },
    });

    const res = await callerA.question.remind();
    expect(res.ok).toBe(true);
    expect(res.waitingCount).toBe(1);
    expect(pushMock).toHaveBeenCalledTimes(1);

    const mailboxAfter = await callerA.question.mailbox();
    expect(mailboxAfter.remindAvailableAt).not.toBeNull();

    // 12시간 내 재요청 차단
    await expect(callerA.question.remind()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });

  it("답하면 상대에게 내용 없이 '답했어요' 푸시를 보낸다", async () => {
    await (await callerFor(userAId)).question.answer({ content: "비밀스러운 답" });

    expect(pushMock).toHaveBeenCalledTimes(1);
    const [calledSpaceId, excludeUserId, build] = pushMock.mock.calls[0] as unknown as [
      string,
      string,
      (t: ReturnType<typeof translator>) => { body: string },
    ];
    expect(calledSpaceId).toBe(spaceId);
    expect(excludeUserId).toBe(userAId);
    const ko = build(translator("ko")).body;
    expect(ko).toBe("민준이 오늘의 질문에 답했어요");
    expect(build(translator("en")).body).toBe("민준 answered today's question");
    expect(ko).not.toContain("비밀스러운 답");
  });

  it("history는 dateKey 커서로 양측 완료된 이전 날을 이어서 준다", async () => {
    await prisma.dailyAnswer.createMany({
      data: ["01", "02", "03", "04", "05"].flatMap((d) => [
        {
          spaceId,
          userId: userAId,
          dateKey: `2026-08-${d}`,
          questionKey: "q001",
          content: `A${d}`,
        },
        {
          spaceId,
          userId: userBId,
          dateKey: `2026-08-${d}`,
          questionKey: "q001",
          content: `B${d}`,
        },
      ]),
    });
    const caller = await callerFor(userAId);

    const first = await caller.question.history({ limit: 2 });
    expect(first.items.map((h) => h.dateKey)).toEqual(["2026-08-05", "2026-08-04"]);
    expect(first.nextCursor).toBe("2026-08-04");

    const second = await caller.question.history({ limit: 2, cursor: first.nextCursor });
    expect(second.items.map((h) => h.dateKey)).toEqual(["2026-08-03", "2026-08-02"]);

    const last = await caller.question.history({ limit: 2, cursor: second.nextCursor });
    expect(last.items.map((h) => h.dateKey)).toEqual(["2026-08-01"]);
    expect(last.nextCursor).toBeUndefined();
  });
});
