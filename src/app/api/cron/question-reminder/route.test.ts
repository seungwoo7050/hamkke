import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localDateKey, shiftDateKey } from "@/lib/daily-question";
import { prisma } from "@/lib/prisma";
import * as timezone from "@/lib/timezone";

vi.mock("next/server", () => ({ connection: async () => {} }));
const sendPushMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/push", () => ({ sendPushToUser: sendPushMock }));

const { GET, POST } = await import("./route");

describe("GET/POST /api/cron/question-reminder", () => {
  const prevSecret = process.env.CRON_SECRET;
  let spaceId: string;
  let userAId: string;
  let userBId: string;

  beforeEach(async () => {
    sendPushMock.mockClear();
    process.env.CRON_SECRET = "test-cron-secret-value";

    const [a, b] = await Promise.all([
      prisma.user.create({
        data: {
          email: `cron-a-${randomUUID()}@example.com`,
          name: "민준",
          timezone: "Asia/Seoul",
          locale: "ko",
        },
      }),
      prisma.user.create({
        data: {
          email: `cron-b-${randomUUID()}@example.com`,
          name: "Alex",
          timezone: "America/New_York",
          locale: "en",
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
    vi.restoreAllMocks();
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;

    await prisma.dailyAnswer.deleteMany({ where: { spaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
    await prisma.space.delete({ where: { id: spaceId } });
  });

  it("CRON_SECRET이 비어 있으면 503으로 비활성화한다", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(new Request("http://localhost:3000/api/cron/question-reminder"));
    expect(res.status).toBe(503);
  });

  it("Authorization Bearer 토큰이 틀리면 401을 반환한다", async () => {
    const res = await POST(
      new Request("http://localhost:3000/api/cron/question-reminder", {
        method: "POST",
        headers: { authorization: "Bearer wrong" },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("비수면 시간대의 미답변 수신자에게 1회만 푸시를 보내고 remindedAt을 마킹한다", async () => {
    vi.spyOn(timezone, "isLikelySleeping").mockReturnValue(false);
    const bToday = localDateKey(new Date(), "America/New_York");
    const pastKey = shiftDateKey(bToday, -1);

    const answer = await prisma.dailyAnswer.create({
      data: {
        spaceId,
        userId: userAId,
        dateKey: pastKey,
        questionKey: "q001",
        content: "어제 답했어",
      },
    });

    const req = () =>
      new Request("http://localhost:3000/api/cron/question-reminder", {
        headers: { authorization: "Bearer test-cron-secret-value" },
      });

    const first = await GET(req());
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { notifiedUsers: number; markedAnswers: number };
    expect(firstBody.notifiedUsers).toBeGreaterThanOrEqual(1);
    expect(firstBody.markedAnswers).toBeGreaterThanOrEqual(1);

    expect(sendPushMock).toHaveBeenCalledWith(
      userBId,
      expect.objectContaining({
        title: "Hamkke",
        body: expect.stringContaining("1 past question"),
      }),
    );

    const updated = await prisma.dailyAnswer.findUniqueOrThrow({ where: { id: answer.id } });
    expect(updated.remindedAt).not.toBeNull();

    // 두 번째 호출 시 이미 마킹된 건은 중복 발송하지 않는다
    sendPushMock.mockClear();
    const second = await POST(req());
    expect(second.status).toBe(200);
    const secondCallsForB = sendPushMock.mock.calls.filter(
      (call) => (call as unknown[])[0] === userBId,
    );
    expect(secondCallsForB).toHaveLength(0);
  });

  it("수신자가 수면 추정 시간대이면 푸시를 보내지 않고 remindedAt도 비워 둔다", async () => {
    vi.spyOn(timezone, "isLikelySleeping").mockReturnValue(true);
    const bToday = localDateKey(new Date(), "America/New_York");
    const pastKey = shiftDateKey(bToday, -1);

    const answer = await prisma.dailyAnswer.create({
      data: {
        spaceId,
        userId: userAId,
        dateKey: pastKey,
        questionKey: "q001",
        content: "잘 자",
      },
    });

    const res = await GET(
      new Request("http://localhost:3000/api/cron/question-reminder", {
        headers: { authorization: "Bearer test-cron-secret-value" },
      }),
    );
    expect(res.status).toBe(200);

    const callsForB = sendPushMock.mock.calls.filter((call) => (call as unknown[])[0] === userBId);
    expect(callsForB).toHaveLength(0);

    const row = await prisma.dailyAnswer.findUniqueOrThrow({ where: { id: answer.id } });
    expect(row.remindedAt).toBeNull();
  });
});
