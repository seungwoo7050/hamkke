// billing.test.ts는 실제 Stripe에 왕복하므로, Stripe와 무관한 사용량 조회는
// 따로 둔다.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_TIER_LIMITS, STORAGE_LIMIT_BYTES } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { createCallerFactory } from "../init";
import { appRouter } from "./_app";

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

describe("billing.usage (통합)", () => {
  let userId: string;
  let spaceId: string;

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: { email: `test-usage-${randomUUID()}@example.com` },
    });
    userId = user.id;
    const space = await prisma.space.create({
      data: {
        status: "active",
        inviteCode: randomUUID().slice(0, 6).toUpperCase(),
        inviteCodeExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    spaceId = space.id;
    await prisma.user.update({ where: { id: userId }, data: { spaceId } });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.subscription.deleteMany({ where: { spaceId } });
    await prisma.moment.deleteMany({ where: { spaceId } });
    await prisma.capsule.deleteMany({ where: { spaceId } });
    await prisma.meetupPin.deleteMany({ where: { spaceId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it("게이팅과 같은 방식으로 센다 - 캡슐은 아직 안 열린 것만", async () => {
    await prisma.moment.createMany({
      data: [1, 2].map((i) => ({ spaceId, uploaderId: userId, mediaUrl: `k${i}` })),
    });
    await prisma.capsule.createMany({
      data: [
        {
          spaceId,
          senderId: userId,
          content: "예약",
          deliverAt: new Date(Date.now() + 86_400_000),
        },
        {
          spaceId,
          senderId: userId,
          content: "열림",
          deliverAt: new Date(Date.now() - 86_400_000),
          deliveredAt: new Date(),
        },
        {
          // 열리는 때는 지났지만 상대가 아직 안 열었다 - 예약 중이 아니다.
          spaceId,
          senderId: userId,
          content: "열렸지만 안 읽음",
          deliverAt: new Date(Date.now() - 60_000),
        },
      ],
    });
    await prisma.meetupPin.create({
      data: { spaceId, label: "카페", lat: 37.5, lng: 127, date: new Date() },
    });

    const usage = await (await callerFor(userId)).billing.usage();
    expect(usage.premium).toBe(false);
    expect(usage.items).toEqual([
      { key: "moments", label: "사진", used: 2, limit: FREE_TIER_LIMITS.moments },
      {
        key: "activeCapsules",
        label: "예약 캡슐",
        used: 1,
        limit: FREE_TIER_LIMITS.activeCapsules,
      },
      { key: "meetupPins", label: "만남 지도", used: 1, limit: FREE_TIER_LIMITS.meetupPins },
    ]);
  });

  it("프리미엄이면 한도 항목이 없다", async () => {
    await prisma.subscription.create({
      data: {
        spaceId,
        stripeCustomerId: `cus_${randomUUID()}`,
        stripeSubscriptionId: `sub_${randomUUID()}`,
        plan: "premium",
        status: "active",
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      },
    });
    expect(await (await callerFor(userId)).billing.usage()).toMatchObject({
      premium: true,
      items: [],
    });
  });

  it("저장 공간은 무료·프리미엄 모두 쓴 바이트와 상한을 보여 준다", async () => {
    await prisma.moment.create({
      data: { spaceId, uploaderId: userId, mediaUrl: "k-photo", mediaSize: 300 },
    });
    await prisma.message.create({
      data: { spaceId, senderId: userId, type: "voice", content: "k-voice", mediaSize: 200 },
    });
    const caller = await callerFor(userId);
    expect((await caller.billing.usage()).storage).toEqual({
      used: 500,
      limit: STORAGE_LIMIT_BYTES.free,
    });

    await prisma.subscription.create({
      data: {
        spaceId,
        stripeCustomerId: `cus_fake_${randomUUID()}`,
        stripeSubscriptionId: `sub_fake_${randomUUID()}`,
        plan: "premium",
        status: "active",
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      },
    });
    expect((await caller.billing.usage()).storage).toEqual({
      used: 500,
      limit: STORAGE_LIMIT_BYTES.premium,
    });
    await prisma.message.deleteMany({ where: { spaceId } });
  });

  it("QUOTA_BYPASS_EMAILS 대상 공간은 unlimited: true, storage.limit: null, items: []을 반환한다", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    vi.stubEnv("QUOTA_BYPASS_EMAILS", user.email!);
    await prisma.moment.create({
      data: { spaceId, uploaderId: userId, mediaUrl: "k-shared", mediaSize: 400 },
    });
    // 같은 R2 키를 채팅이 공유해도 중복 집계하지 않는다.
    await prisma.message.create({
      data: { spaceId, senderId: userId, type: "image", content: "k-shared", mediaSize: 400 },
    });
    await prisma.message.create({
      data: { spaceId, senderId: userId, type: "image", content: "k-chat-only", mediaSize: 150 },
    });

    const caller = await callerFor(userId);
    const usage = await caller.billing.usage();
    expect(usage.unlimited).toBe(true);
    expect(usage.items).toEqual([]);
    expect(usage.storage).toEqual({ used: 550, limit: null });
    expect(usage.storageBreakdown).toEqual({ moments: 400, chatOnly: 150 });
    await prisma.message.deleteMany({ where: { spaceId } });
  });

  it("setAutoPruneChatMedia로 채팅 미디어 자동 정리 옵션을 토글한다", async () => {
    const caller = await callerFor(userId);
    expect((await caller.billing.usage()).autoPruneChatMedia).toBe(false);
    await caller.billing.setAutoPruneChatMedia({ enabled: true });
    expect((await caller.billing.usage()).autoPruneChatMedia).toBe(true);
    await caller.billing.setAutoPruneChatMedia({ enabled: false });
    expect((await caller.billing.usage()).autoPruneChatMedia).toBe(false);
  });
});
