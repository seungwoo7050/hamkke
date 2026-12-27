import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { createCallerFactory } from "@/server/trpc/init";
import { appRouter } from "@/server/trpc/routers/_app";
import {
  cleanupExpiredDemos,
  createDemoSession,
  deleteDemoAccount,
  DEMO_TTL_MS,
  isDemoBotEmail,
  isDemoEmail,
  pickBotChatReply,
} from "./demo";

const createCaller = createCallerFactory(appRouter);
const HANGUL = /[가-힣]/;

async function callerFor(userId: string, locale: "ko" | "en" = "ko") {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return createCaller({
    session: {
      user: {
        id: user.id,
        spaceId: user.spaceId,
        locale,
        name: user.name,
        email: user.email,
        image: null,
      },
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    },
    baseUrl: "http://localhost:3000",
    locale,
  });
}

describe("데모 모드 및 봇 파트너", () => {
  it("이메일 규칙으로 데모 사용자와 봇 파트너를 구분한다", () => {
    expect(isDemoEmail("demo-abc@demo.hamkke.local")).toBe(true);
    expect(isDemoEmail("bot-abc@demo.hamkke.local")).toBe(true);
    expect(isDemoEmail("user@example.com")).toBe(false);
    expect(isDemoBotEmail("bot-abc@demo.hamkke.local")).toBe(true);
    expect(isDemoBotEmail("demo-abc@demo.hamkke.local")).toBe(false);
  });

  it("언어별(ko/en) 규칙 기반 답장을 고르고 영어 답장에는 한글이 섞이지 않는다", () => {
    const koGreeting = pickBotChatReply("안녕 오늘 어때?", "ko", 0);
    expect(HANGUL.test(koGreeting)).toBe(true);

    const enGreeting = pickBotChatReply("Hey, how are you?", "en", 0);
    expect(HANGUL.test(enGreeting)).toBe(false);

    const enFallback = pickBotChatReply("random message 123", "en", 2);
    expect(HANGUL.test(enFallback)).toBe(false);
  });

  it("ko/en 데모 세션을 생성하면 샘플 데이터가 채워지고 영어 시드에는 한글이 없다", async () => {
    const koDemo = await createDemoSession("ko");
    const enDemo = await createDemoSession("en");

    try {
      const [koMessages, koSession, enMessages, enCapsules, enUsers] = await Promise.all([
        prisma.message.findMany({ where: { spaceId: koDemo.spaceId } }),
        prisma.session.findUnique({ where: { sessionToken: koDemo.sessionToken } }),
        prisma.message.findMany({ where: { spaceId: enDemo.spaceId } }),
        prisma.capsule.findMany({ where: { spaceId: enDemo.spaceId } }),
        prisma.user.findMany({ where: { spaceId: enDemo.spaceId } }),
      ]);

      expect(koSession?.userId).toBe(koDemo.userId);
      expect(koMessages.length).toBeGreaterThanOrEqual(4);
      expect(enCapsules.length).toBe(2);

      for (const m of enMessages) expect(HANGUL.test(m.content)).toBe(false);
      for (const c of enCapsules) expect(HANGUL.test(c.content)).toBe(false);
      for (const u of enUsers) expect(HANGUL.test(u.name ?? "")).toBe(false);
    } finally {
      await deleteDemoAccount(koDemo.userId);
      await deleteDemoAccount(enDemo.userId);
    }
  });

  it("채팅·터치·오늘의 질문에 봇 파트너가 현재 언어로 응답하고 결제·업로드는 차단한다", async () => {
    const demo = await createDemoSession("en");

    try {
      const caller = await callerFor(demo.userId, "en");

      // 1) 채팅 전송 → 봇 답장 + 읽음 처리
      const sent = await caller.chat.send({ content: "I miss you!" });
      const afterChat = await prisma.message.findMany({
        where: { spaceId: demo.spaceId },
        orderBy: { createdAt: "asc" },
      });
      const updatedSent = afterChat.find((m) => m.id === sent.id);
      const botReply = afterChat[afterChat.length - 1];
      expect(updatedSent?.readAt).not.toBeNull();
      expect(botReply.senderId).toBe(demo.botId);
      expect(HANGUL.test(botReply.content)).toBe(false);

      // 2) 터치 전송 → 봇 맞터치
      const beforeTouches = await prisma.touch.count({ where: { spaceId: demo.spaceId } });
      await caller.touch.send();
      const afterTouches = await prisma.touch.findMany({
        where: { spaceId: demo.spaceId },
        orderBy: { createdAt: "desc" },
      });
      expect(afterTouches.length).toBe(beforeTouches + 2);
      expect(afterTouches[0].senderId).toBe(demo.botId);

      // 3) 오늘의 질문 답변 → 상대 답 공개 + 봇 채팅 반응
      const beforeCount = await prisma.message.count({ where: { spaceId: demo.spaceId } });
      await caller.question.answer({ content: "Walking by the river!" });
      const today = await caller.question.today();
      expect(today.partnerAnswer).toBeTruthy();
      expect(HANGUL.test(today.partnerAnswer ?? "")).toBe(false);
      const afterCount = await prisma.message.count({ where: { spaceId: demo.spaceId } });
      expect(afterCount).toBe(beforeCount + 1);

      // 4) 결제·미디어 업로드 차단
      await expect(caller.billing.createCheckoutSession()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        caller.chat.createImageUploadUrl({ contentType: "image/png", size: 1024 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller.moment.createUploadUrl({ contentType: "image/png", size: 1024 }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      // 5) 순간 공유 시 데모 봇이 현재 언어로 반응한다
      const demoMoment = await prisma.moment.create({
        data: {
          spaceId: demo.spaceId,
          uploaderId: demo.userId,
          mediaUrl: `moments/${demo.spaceId}/demo-1.jpg`,
          mediaKind: "image",
          placeName: "Central Park",
        },
      });
      await caller.chat.shareMoment({ momentId: demoMoment.id, comment: "Remember this?" });
      const latestMsgs = await prisma.message.findMany({
        where: { spaceId: demo.spaceId },
        orderBy: { createdAt: "desc" },
        take: 1,
      });
      expect(latestMsgs[0]?.senderId).toBe(demo.botId);
      expect(HANGUL.test(latestMsgs[0]?.content ?? "")).toBe(false);
    } finally {
      await deleteDemoAccount(demo.userId);
    }

    // 종료 후 공간과 양쪽 계정이 모두 정리된다
    expect(await prisma.space.findUnique({ where: { id: demo.spaceId } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: demo.userId } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: demo.botId } })).toBeNull();
  });

  it("만료된(24시간 초과) 데모 공간만 선택적으로 정리한다", async () => {
    const expired = await createDemoSession("ko");
    const fresh = await createDemoSession("ko");

    try {
      await prisma.space.update({
        where: { id: expired.spaceId },
        data: { createdAt: new Date(Date.now() - DEMO_TTL_MS - 60_000) },
      });

      const removed = await cleanupExpiredDemos();
      expect(removed).toBeGreaterThanOrEqual(1);
      expect(await prisma.space.findUnique({ where: { id: expired.spaceId } })).toBeNull();
      expect(await prisma.user.findUnique({ where: { id: expired.botId } })).toBeNull();
      expect(await prisma.space.findUnique({ where: { id: fresh.spaceId } })).not.toBeNull();
    } finally {
      await deleteDemoAccount(expired.userId);
      await deleteDemoAccount(fresh.userId);
    }
  });
});
